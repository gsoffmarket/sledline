import { describe, expect, test } from "vitest";
import type { Bar, Calendar } from "./phoenix";
import { bandEdgeStress, closures, nyToUtc, reopenMoves, uniformGap, worstRecorded, type Exposure, type ReopenMove } from "./reopen";

const weekday = (internal: { start: string; end: string }[]) => ({ CASH_SESSION: [{ start: "09:30:00", end: "16:00:00" }], INTERNAL: internal });
// Shaped like phoenixcdn.trade/calendars/us_equities_extended.json.
const equities: Calendar = {
  id: "us_equities_extended",
  weekly_schedule: {
    Sun: { INTERNAL: [{ start: "00:00:00", end: "20:00:00" }], OVERNIGHT: [{ start: "20:00:00", end: "00:00:00" }] },
    Mon: weekday([]),
    Tue: weekday([]),
    Wed: weekday([]),
    Thu: weekday([]),
    Fri: weekday([{ start: "20:00:00", end: "00:00:00" }]),
    Sat: { INTERNAL: [{ start: "00:00:00", end: "12:00:00" }, { start: "12:00:00", end: "00:00:00" }] },
  },
  date_overrides: {
    "2026-11-25": weekday([{ start: "20:00:00", end: "00:00:00" }]),
    "2026-11-26": { INTERNAL: [{ start: "00:00:00", end: "12:00:00" }, { start: "12:00:00", end: "00:00:00" }] },
  },
};
// Shaped like phoenixcdn.trade/calendars/cme_commodities.json: a daily one-hour break and a weekend.
const daily = { active_hours: [{ start: "00:00:00", end: "17:00:00" }, { start: "18:00:00", end: "00:00:00" }], inactive_hours: [{ start: "17:00:00", end: "18:00:00" }] };
const commodities: Calendar = {
  id: "cme_commodities",
  weekly_schedule: {
    Sun: { active_hours: [{ start: "18:00:00", end: "00:00:00" }], inactive_hours: [{ start: "00:00:00", end: "18:00:00" }] },
    Mon: daily,
    Tue: daily,
    Wed: daily,
    Thu: daily,
    Fri: { active_hours: [{ start: "00:00:00", end: "17:00:00" }], inactive_hours: [{ start: "17:00:00", end: "00:00:00" }] },
    Sat: { active_hours: [], inactive_hours: [{ start: "00:00:00", end: "00:00:00" }] },
  },
  date_overrides: {},
};

const iso = (ms: number) => new Date(ms).toISOString();
const utc = (text: string) => Date.parse(text);

describe("nyToUtc", () => {
  test.each([
    ["2026-12-04", "20:00:00", "2026-12-05T01:00:00.000Z"],
    ["2026-07-10", "20:00:00", "2026-07-11T00:00:00.000Z"],
    ["2026-03-08", "03:00:00", "2026-03-08T07:00:00.000Z"],
    ["2026-11-01", "20:00:00", "2026-11-02T01:00:00.000Z"],
  ])("converts %s %s New York time to %s", (date, time, expected) => {
    expect(iso(nyToUtc(date, time))).toBe(expected);
  });
});

describe("closures", () => {
  test("finds the equities weekend from Friday 20:00 to Sunday 20:00 New York time", () => {
    const found = closures(equities, utc("2026-12-04T00:00:00Z"), utc("2026-12-06T00:00:00Z"));
    expect(found.map((c) => [iso(c.closeAt), iso(c.reopenAt)])).toEqual([["2026-12-05T01:00:00.000Z", "2026-12-07T01:00:00.000Z"]]);
  });

  test("keeps the weekend whole across the end of daylight saving time", () => {
    const found = closures(equities, utc("2026-10-30T00:00:00Z"), utc("2026-11-01T00:00:00Z"));
    expect(found.map((c) => [iso(c.closeAt), iso(c.reopenAt)])).toEqual([["2026-10-31T00:00:00.000Z", "2026-11-02T01:00:00.000Z"]]);
  });

  test("applies dated overrides for holidays", () => {
    const found = closures(equities, utc("2026-11-25T00:00:00Z"), utc("2026-11-27T00:00:00Z"));
    expect(found.map((c) => [iso(c.closeAt), iso(c.reopenAt)])).toEqual([["2026-11-26T01:00:00.000Z", "2026-11-27T05:00:00.000Z"]]);
  });

  test("reads commodities calendars and ignores the daily one-hour break", () => {
    const found = closures(commodities, utc("2026-11-30T00:00:00Z"), utc("2026-12-07T00:00:00Z"));
    expect(found.map((c) => [iso(c.closeAt), iso(c.reopenAt)])).toEqual([["2026-12-04T22:00:00.000Z", "2026-12-06T23:00:00.000Z"]]);
  });

  test("returns only closures that start inside the range", () => {
    expect(closures(equities, utc("2026-12-05T02:00:00Z"), utc("2026-12-07T00:00:00Z"))).toEqual([]);
  });
});

describe("reopenMoves", () => {
  const closure = { closeAt: utc("2026-12-05T01:00:00Z"), reopenAt: utc("2026-12-07T01:00:00Z") };
  const bar = (time: string, low: number, high: number, close: number): Bar => ({ time: utc(time), open: close, high, low, close, source: "phoenix" });

  test("measures the first reopen hour against the last close", () => {
    const bars = [bar("2026-12-05T00:00:00Z", 99, 101, 100), bar("2026-12-07T01:00:00Z", 92, 103, 95)];
    const [move] = reopenMoves(bars, [closure]);
    expect(move.closeMark).toBe(100);
    expect(move.down).toBeCloseTo(-0.08);
    expect(move.up).toBeCloseTo(0.03);
  });

  test("skips a closure with a missing bar on either side", () => {
    expect(reopenMoves([bar("2026-12-05T00:00:00Z", 99, 101, 100)], [closure])).toEqual([]);
    expect(reopenMoves([bar("2026-12-07T01:00:00Z", 92, 103, 95)], [closure])).toEqual([]);
  });
});

describe("worstRecorded", () => {
  const move = (reopenAt: number, down: number, up: number): ReopenMove => ({ closeAt: reopenAt - 1, reopenAt, closeMark: 100, down, up, source: "phoenix" });
  const exposures: Exposure[] = [
    { symbol: "NVDA", notionalUsd: 10_000, side: "long", maxLeverage: 20 },
    { symbol: "GOLD", notionalUsd: 5_000, side: "short", maxLeverage: 10 },
  ];

  test("picks the reopen that costs the whole account the most, each market against its side", () => {
    const history = new Map([
      ["NVDA", [move(1, -0.05, 0.01), move(2, -0.02, 0.01)]],
      ["GOLD", [move(1, -0.01, 0.01), move(2, -0.01, 0.12)]],
    ]);
    // Reopen 1 costs 500 + 50; reopen 2 costs 200 + 600.
    const scenario = worstRecorded(exposures, history);
    expect(scenario?.reopenAt).toBe(2);
    expect(Object.fromEntries(scenario?.moves ?? [])).toEqual({ NVDA: -0.02, GOLD: 0.12 });
  });

  test("ignores reopens that lack data for a held market", () => {
    const history = new Map([
      ["NVDA", [move(1, -0.02, 0.01), move(2, -0.30, 0.01)]],
      ["GOLD", [move(1, -0.01, 0.01)]],
    ]);
    expect(worstRecorded(exposures, history)?.reopenAt).toBe(1);
  });

  test("returns null without any complete reopen", () => {
    expect(worstRecorded(exposures, new Map())).toBeNull();
  });
});

describe("bandEdgeStress", () => {
  const move = (down: number, up: number): ReopenMove => ({ closeAt: 0, reopenAt: 1, closeMark: 100, down, up, source: "phoenix" });
  const exposures: Exposure[] = [
    { symbol: "NVDA", notionalUsd: 1, side: "long", maxLeverage: 20 },
    { symbol: "GOLD", notionalUsd: 1, side: "short", maxLeverage: 10 },
  ];

  test("drifts to the adverse band edge, then applies the market's worst recorded snap", () => {
    const history = new Map([
      ["NVDA", [move(-0.02, 0.01), move(-0.06, 0.03)]],
      ["GOLD", [move(-0.01, 0.04), move(-0.03, 0.02)]],
    ]);
    const moves = bandEdgeStress(exposures, history).moves;
    expect(moves.get("NVDA")).toBeCloseTo(0.95 * 0.94 - 1);
    expect(moves.get("GOLD")).toBeCloseTo(1.1 * 1.04 - 1);
  });

  test("uses the band edge alone when a market has no recorded reopen", () => {
    const moves = bandEdgeStress(exposures, new Map()).moves;
    expect(moves.get("NVDA")).toBeCloseTo(-0.05);
    expect(moves.get("GOLD")).toBeCloseTo(0.1);
  });

  test("never lets a favourable recorded move soften the stress", () => {
    const moves = bandEdgeStress(exposures, new Map([["NVDA", [move(0.02, 0.05)]]])).moves;
    expect(moves.get("NVDA")).toBeCloseTo(-0.05);
  });
});

describe("uniformGap", () => {
  test("moves longs down and shorts up", () => {
    const exposures: Exposure[] = [
      { symbol: "NVDA", notionalUsd: 1, side: "long", maxLeverage: 20 },
      { symbol: "GOLD", notionalUsd: 1, side: "short", maxLeverage: 10 },
    ];
    expect(Object.fromEntries(uniformGap(exposures, 0.1).moves)).toEqual({ NVDA: -0.1, GOLD: 0.1 });
  });

  test.each([0, 1, -0.1, Number.NaN])("rejects gap %s", (gap) => {
    expect(() => uniformGap([], gap)).toThrow(/gap must be a fraction/);
  });
});
