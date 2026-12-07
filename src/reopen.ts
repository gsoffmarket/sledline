// Pure reopen maths: when markets close and reopen (from Phoenix's calendars), how far prices moved at
// past reopens (from mark-price candles), and which reopen hurts a given account most. No I/O.
import type { Bar, Calendar } from "./phoenix";

/** Closure is one stretch of internal pricing: Phoenix stops following the outside price at `closeAt`. */
export type Closure = { closeAt: number; reopenAt: number };

/** ReopenMove is how far a market's mark moved from its last outside price to the first hour after reopen. */
export type ReopenMove = {
  closeAt: number;
  reopenAt: number;
  closeMark: number;
  /** Worst move for a long and for a short within the first hour after reopen, as fractions. */
  down: number;
  up: number;
  source: string;
};

/** Exposure is one position, reduced to what the scenario maths needs. */
export type Exposure = { symbol: string; notionalUsd: number; side: "long" | "short"; maxLeverage: number };

const HOUR_MS = 3_600_000;
const CLOSURE_MIN_MS = 12 * HOUR_MS;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
// Session names that mean Phoenix prices the market internally: equities calendars say INTERNAL, the
// CME commodities calendar says inactive_hours.
const CLOSED_SESSIONS = ["INTERNAL", "inactive_hours"];

/**
 * closures lists internal-pricing stretches of at least 12 hours (weekends and holidays) that start
 * between `fromMs` and `toMs`. Calendar times are New York local; DST is resolved per day.
 */
export function closures(calendar: Calendar, fromMs: number, toMs: number): Closure[] {
  const intervals: [number, number][] = [];
  // A closure that starts in range can begin days earlier in the calendar (a long weekend) and end
  // days later, so the walk covers a margin on both sides and filters at the end.
  const lastDate = nyDate(toMs + 3 * 24 * HOUR_MS);
  for (let date = nyDate(fromMs - 2 * 24 * HOUR_MS); date <= lastDate; date = nextDate(date)) {
    const schedule = calendar.date_overrides[date] ?? calendar.weekly_schedule[WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]];
    for (const { start, end } of CLOSED_SESSIONS.flatMap((session) => schedule?.[session] ?? [])) {
      const startMs = nyToUtc(date, start);
      const endMs = end === "00:00:00" ? nyToUtc(nextDate(date), "00:00:00") : nyToUtc(date, end);
      intervals.push([startMs, endMs]);
    }
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const interval of intervals) {
    const last = merged.at(-1);
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else merged.push([...interval]);
  }
  return merged
    .filter(([start, end]) => end - start >= CLOSURE_MIN_MS && start >= fromMs && start < toMs)
    .map(([closeAt, reopenAt]) => ({ closeAt, reopenAt }));
}

/**
 * reopenMoves measures each closure from hourly mark bars: the close of the last bar before `closeAt`
 * against the low and high of the first hour after `reopenAt`. Closures without bars are skipped.
 */
export function reopenMoves(bars: Bar[], periods: Closure[]): ReopenMove[] {
  const byTime = new Map(bars.map((bar) => [bar.time, bar]));
  return periods.flatMap((period) => {
    const before = byTime.get(period.closeAt - HOUR_MS);
    const after = byTime.get(period.reopenAt);
    if (!before || !after || before.close <= 0) return [];
    return [{
      closeAt: period.closeAt,
      reopenAt: period.reopenAt,
      closeMark: before.close,
      down: after.low / before.close - 1,
      up: after.high / before.close - 1,
      source: after.source,
    }];
  });
}

/** Scenario is one joint move applied to every market an account holds, as fractions of today's mark. */
export type Scenario = { id: string; label: string; reopenAt: number | null; moves: Map<string, number> };

/**
 * worstRecorded picks the past reopen that would have cost these exposures the most, moving every
 * market at once against the side held. Only reopens with data for every held market count.
 */
export function worstRecorded(exposures: Exposure[], history: Map<string, ReopenMove[]>): Scenario | null {
  const reopens = new Set(exposures.flatMap((exposure) => (history.get(exposure.symbol) ?? []).map((move) => move.reopenAt)));
  let worst: { loss: number; reopenAt: number; moves: Map<string, number> } | null = null;
  for (const reopenAt of reopens) {
    const moves = new Map<string, number>();
    let loss = 0;
    for (const exposure of exposures) {
      const move = history.get(exposure.symbol)?.find((candidate) => candidate.reopenAt === reopenAt);
      if (!move) break;
      const adverse = exposure.side === "long" ? move.down : move.up;
      moves.set(exposure.symbol, adverse);
      loss += exposure.side === "long" ? -adverse * exposure.notionalUsd : adverse * exposure.notionalUsd;
    }
    if (moves.size !== exposures.length) continue;
    if (!worst || loss > worst.loss) worst = { loss, reopenAt, moves };
  }
  if (!worst) return null;
  return { id: "worst-recorded", label: "Worst recorded reopen", reopenAt: worst.reopenAt, moves: worst.moves };
}

/**
 * bandEdgeStress is the PRD's "band edge plus the worst recorded open": while closed, Phoenix lets a
 * thin book drift each market up to 1/maxLeverage from its close, and the reopen then snaps by that
 * market's worst recorded move. Every held market takes both, against the side held.
 */
export function bandEdgeStress(exposures: Exposure[], history: Map<string, ReopenMove[]>): Scenario {
  const moves = new Map<string, number>();
  for (const exposure of exposures) {
    assert(exposure.maxLeverage > 1, `${exposure.symbol}: max leverage must exceed 1, got ${exposure.maxLeverage}`);
    const band = 1 / exposure.maxLeverage;
    const recorded = history.get(exposure.symbol) ?? [];
    if (exposure.side === "long") {
      const snap = Math.min(0, ...recorded.map((move) => move.down));
      moves.set(exposure.symbol, (1 - band) * (1 + snap) - 1);
    } else {
      const snap = Math.max(0, ...recorded.map((move) => move.up));
      moves.set(exposure.symbol, (1 + band) * (1 + snap) - 1);
    }
  }
  return { id: "band-edge", label: "Band edge plus worst recorded reopen", reopenAt: null, moves };
}

/** uniformGap moves every held market by `gap` against the side held. */
export function uniformGap(exposures: Exposure[], gap: number): Scenario {
  assert(gap > 0 && gap < 1, `gap must be a fraction in (0, 1), got ${gap}`);
  return {
    id: `gap-${gap.toFixed(4)}`,
    label: `Every closing market ${(gap * 100).toFixed(1)}% against you`,
    reopenAt: null,
    moves: new Map(exposures.map((exposure) => [exposure.symbol, exposure.side === "long" ? -gap : gap])),
  };
}

function nyDate(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
}

function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + 24 * HOUR_MS).toISOString().slice(0, 10);
}

/** nyToUtc converts a New York wall-clock time on `date` to a UTC instant. */
export function nyToUtc(date: string, time: string): number {
  const guess = Date.parse(`${date}T${time}Z`);
  // Near a DST switch the offset at the guess and at the answer can differ; one correction settles it.
  return guess - nyOffsetMs(guess - nyOffsetMs(guess));
}

function nyOffsetMs(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(ms);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
