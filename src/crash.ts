// Crash test: from a wallet to fork results. Every subaccount with weekend-closing positions faces the
// same reopen, because one reopen moves every market at once. Each scenario runs from the same
// snapshot; Phoenix's program on the fork decides every liquidation. The fix is the smallest USDC
// deposit per subaccount that keeps it off the liquidation path in every scenario, and it counts only
// once a rerun on the fork confirms it.
import { Fork, type Margin } from "./fork";
import { calendar, candles, markets, markPrices, traderState, type Market, type Subaccount } from "./phoenix";
import { bandEdgeStress, closures, reopenMoves, uniformGap, worstRecorded, type Exposure, type ReopenMove, type Scenario } from "./reopen";
import type { SolanaRpc } from "./solana";

/** FORK_LABEL is shown beside every number that came from the fork. */
export const FORK_LABEL = "Fork result (LiteSVM mainnet fork)";

/** Verdict is what Phoenix did to a subaccount at a forced reopen. */
export type Verdict = "survives" | "liquidated" | "underwater";

/** Run is one scenario played on the fork for one subaccount. */
export type Run = {
  scenarioId: string;
  afterReopen: Margin;
  liquidations: { symbol: string; outcome: string }[];
  end: Margin;
  verdict: Verdict;
};

/** Fix is a verified deposit in whole USDC: every scenario rerun on the fork with it survives. */
export type Fix = { depositUsd: number; runs: Run[] };

/**
 * Breaking is the smallest gap, every closing market against the side held, at which Phoenix
 * liquidates the subaccount, with that reopen played out on the fork. Null when even
 * BREAKING_GAP_MAX does not.
 */
export type Breaking = { gap: number; run: Run } | null;

/** AccountReport is the crash test of one subaccount. */
export type AccountReport = {
  subaccount: number;
  exposures: Exposure[];
  before: Margin;
  runs: Run[];
  fix: Fix | null;
  breaking: Breaking;
};

/** ScenarioSummary is a scenario in plain data, ready to send to a browser; times are RFC 3339 UTC. */
export type ScenarioSummary = { id: string; label: string; reopenAt: string | null; moves: Record<string, number> };

/** CrashReport is everything the crash test found for one wallet. */
export type CrashReport = {
  authority: string;
  label: typeof FORK_LABEL;
  testedAt: string;
  scenarios: ScenarioSummary[];
  accounts: AccountReport[];
};

const HISTORY_DAYS = 365;
const HISTORY_TTL_MS = 6 * 3_600_000;
// Deposit headroom over the deficit Phoenix reports: maintenance margin itself grows a little as
// prices move, and a fix that only just clears the line is not one a trader should rely on.
const FIX_HEADROOM = 1.15;
const FIX_ROUNDING_USD = 10;
const FIX_ATTEMPTS_MAX = 4;
const BREAKING_GAP_MAX = 0.6;
// Seven halvings of 60% find the breaking gap to within half a percent.
const BREAKING_SEARCH_STEPS = 7;

const historyCache = new Map<string, { fetchedAt: number; moves: ReopenMove[] }>();

/**
 * crashTest runs the full crash test for `authority`. `progress` hears each stage as it starts. It
 * throws NoClosingExposureError when no subaccount holds a market that closes for the weekend.
 */
export async function crashTest(rpc: SolanaRpc, authority: string, progress: (stage: string) => void): Promise<CrashReport> {
  progress("Reading the account from Phoenix");
  const [catalog, subaccounts, marks] = await Promise.all([markets(), traderState(authority), markPrices()]);
  const bySymbol = new Map(catalog.map((market) => [market.symbol, market]));
  const exposed = subaccounts
    .map((sub) => ({ sub, exposures: closingExposures(sub, bySymbol, marks) }))
    .filter(({ exposures }) => exposures.length > 0);
  if (exposed.length === 0) throw new NoClosingExposureError(authority);

  progress("Measuring every recorded reopen for the markets held");
  const allExposures = mergeExposures(exposed.flatMap(({ exposures }) => exposures));
  const history = await reopenHistory(allExposures.map((exposure) => bySymbol.get(exposure.symbol)!));
  const scenarios = [worstRecorded(allExposures, history), bandEdgeStress(allExposures, history)].filter((scenario) => scenario !== null);

  progress("Copying the account onto a mainnet fork");
  const spotSymbols = [...new Set(exposed.flatMap(({ sub }) => sub.spotSymbols))];
  const fork = await Fork.open(rpc, authority, exposed.map(({ sub }) => sub.index), catalog, spotSymbols, marks);
  const snapshot = fork.snapshot();

  const accounts: AccountReport[] = [];
  for (const { sub, exposures } of exposed) {
    progress(`Forcing the reopen on subaccount ${sub.index}`);
    const before = await fork.margin(sub.index);
    const runs: Run[] = [];
    for (const scenario of scenarios) runs.push(await play(fork.restored(snapshot), sub.index, scenario, 0));
    progress(`Finding and verifying the fix for subaccount ${sub.index}`);
    const fix = await findFix(fork, snapshot, sub.index, scenarios, runs);
    progress(`Finding the gap that breaks subaccount ${sub.index}`);
    const breaking = await findBreakingGap(fork, snapshot, sub.index, allExposures);
    accounts.push({ subaccount: sub.index, exposures, before, runs, fix, breaking });
  }

  return {
    authority,
    label: FORK_LABEL,
    testedAt: new Date().toISOString(),
    scenarios: scenarios.map((scenario) => ({
      ...scenario,
      reopenAt: scenario.reopenAt === null ? null : new Date(scenario.reopenAt).toISOString(),
      moves: Object.fromEntries(scenario.moves),
    })),
    accounts,
  };
}

/** NoClosingExposureError means the wallet holds nothing that a weekend reopen can gap. */
export class NoClosingExposureError extends Error {
  constructor(authority: string) {
    super(`${authority} holds no Phoenix positions in markets that close for the weekend`);
  }
}

async function play(fork: Fork, subaccount: number, scenario: Scenario, depositUsd: number): Promise<Run> {
  if (depositUsd > 0) await fork.creditCollateral(subaccount, depositUsd);
  const targets = new Map([...scenario.moves].map(([symbol, move]) => [symbol, fork.price(symbol) * (1 + move)]));
  await fork.reopen(targets);
  const afterReopen = await fork.margin(subaccount);
  const prices = new Map(fork.held.map((market) => [market.symbol, fork.price(market.symbol)]));
  const attempts = afterReopen.liquidatable ? await fork.liquidate(subaccount, prices) : [];
  const end = await fork.margin(subaccount);
  return {
    scenarioId: scenario.id,
    afterReopen,
    liquidations: attempts.map(({ symbol, outcome }) => ({ symbol, outcome })),
    end,
    verdict: !afterReopen.liquidatable ? "survives" : afterReopen.effectiveCollateral <= 0 ? "underwater" : "liquidated",
  };
}

/**
 * findFix sizes a deposit from the deepest deficit Phoenix reported, then proves it on the fork. A
 * deposit raises effective collateral one for one, but a rerun is the only evidence that counts, so
 * a deposit that still fails is raised and tried again.
 */
async function findFix(fork: Fork, snapshot: Uint8Array, subaccount: number, scenarios: Scenario[], runs: Run[]): Promise<Fix | null> {
  const deficit = Math.max(0, ...runs.map((run) => run.afterReopen.maintenanceMargin - run.afterReopen.effectiveCollateral));
  if (deficit === 0) return null;
  let depositUsd = roundUp(deficit * FIX_HEADROOM);
  for (let attempt = 0; attempt < FIX_ATTEMPTS_MAX; attempt++) {
    const verified: Run[] = [];
    for (const scenario of scenarios) verified.push(await play(fork.restored(snapshot), subaccount, scenario, depositUsd));
    if (verified.every((run) => run.verdict === "survives")) return { depositUsd, runs: verified };
    const remaining = Math.max(...verified.map((run) => run.afterReopen.maintenanceMargin - run.afterReopen.effectiveCollateral));
    depositUsd = roundUp(depositUsd + Math.max(remaining, 0) * FIX_HEADROOM + FIX_ROUNDING_USD);
  }
  throw new Error(`subaccount ${subaccount}: no deposit survived ${FIX_ATTEMPTS_MAX} reruns on the fork`);
}

/**
 * findBreakingGap bisects the uniform gap with Hawkeye's liquidatable flag, which is Phoenix's own
 * margin check, then plays the breaking gap out so Phoenix's liquidations are on record.
 */
async function findBreakingGap(fork: Fork, snapshot: Uint8Array, subaccount: number, exposures: Exposure[]): Promise<Breaking> {
  const liquidatableAt = async (gap: number) => {
    const trial = fork.restored(snapshot);
    const scenario = uniformGap(exposures, gap);
    await trial.reopen(new Map([...scenario.moves].map(([symbol, move]) => [symbol, trial.price(symbol) * (1 + move)])));
    return (await trial.margin(subaccount)).liquidatable;
  };
  if (!(await liquidatableAt(BREAKING_GAP_MAX))) return null;
  let survived = 0;
  let broke = BREAKING_GAP_MAX;
  for (let step = 0; step < BREAKING_SEARCH_STEPS; step++) {
    const middle = (survived + broke) / 2;
    if (await liquidatableAt(middle)) broke = middle;
    else survived = middle;
  }
  return { gap: broke, run: await play(fork.restored(snapshot), subaccount, uniformGap(exposures, broke), 0) };
}

function closingExposures(sub: Subaccount, markets: Map<string, Market>, marks: Map<string, number>): Exposure[] {
  return sub.positions.flatMap((position) => {
    const market = markets.get(position.symbol);
    const mark = marks.get(position.symbol);
    if (!market?.calendarUri || !mark || position.baseLots === 0n) return [];
    const size = Math.abs(Number(position.baseLots)) / 10 ** market.baseLotsDecimals;
    return [{ symbol: position.symbol, notionalUsd: size * mark, side: position.baseLots > 0n ? "long" : "short", maxLeverage: market.maxLeverage }];
  });
}

// A wallet can hold the same market long in one subaccount and short in another; the scenario moves a
// market one way, so it follows the side with the larger notional.
function mergeExposures(exposures: Exposure[]): Exposure[] {
  const net = new Map<string, Exposure>();
  for (const exposure of exposures) {
    const signed = exposure.side === "long" ? exposure.notionalUsd : -exposure.notionalUsd;
    const previous = net.get(exposure.symbol);
    const total = (previous ? (previous.side === "long" ? previous.notionalUsd : -previous.notionalUsd) : 0) + signed;
    net.set(exposure.symbol, { ...exposure, notionalUsd: Math.abs(total), side: total >= 0 ? "long" : "short" });
  }
  return [...net.values()];
}

async function reopenHistory(held: Market[]): Promise<Map<string, ReopenMove[]>> {
  const history = new Map<string, ReopenMove[]>();
  const now = Date.now();
  const fromMs = now - HISTORY_DAYS * 24 * 3_600_000;
  for (const market of held) {
    const cached = historyCache.get(market.symbol);
    if (cached && now - cached.fetchedAt < HISTORY_TTL_MS) {
      history.set(market.symbol, cached.moves);
      continue;
    }
    // Sequential on purpose: Phoenix's API rate-limits bursts, and history is cached for hours.
    const [hours, bars] = await Promise.all([calendar(market.calendarUri!), candles(market.symbol, "1h", fromMs, now)]);
    const moves = reopenMoves(bars, closures(hours, fromMs, now));
    historyCache.set(market.symbol, { fetchedAt: now, moves });
    history.set(market.symbol, moves);
  }
  return history;
}

function roundUp(usd: number): number {
  return Math.ceil(usd / FIX_ROUNDING_USD) * FIX_ROUNDING_USD;
}
