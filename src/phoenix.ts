// Phoenix HTTP adapter: market metadata, trader state, mark prices, candles and market calendars from
// perp-api.phoenix.trade. Responses are parsed into the narrow shapes Sledline uses, once, here.
const API = "https://perp-api.phoenix.trade";
const TIMEOUT_MS = 15_000;
const RETRIES_MAX = 5;

/** Market is the slice of Phoenix market metadata a crash test needs. */
export type Market = {
  symbol: string;
  assetId: number;
  assetClass: string;
  orderbook: string;
  spline: string;
  tickSize: number;
  baseLotsDecimals: number;
  maxLeverage: number;
  maxLiquidationLots: bigint;
  isolatedOnly: boolean;
  /** calendarUri is set only for markets that switch to internal pricing when their outside market closes. */
  calendarUri: string | null;
};

/** Position is one open perp position in a trader subaccount. */
export type Position = {
  symbol: string;
  baseLots: bigint;
  entryPrice: number;
  stopLossCount: number;
};

/** Subaccount is a Phoenix trader account: index 0 is cross margin, the rest are isolated. */
export type Subaccount = {
  index: number;
  collateralUsd: number;
  /** spotSymbols names non-USDC collateral; each is valued at the index price of the perp of the same symbol. */
  spotSymbols: string[];
  positions: Position[];
};

/** Bar is one mark-price candle; `source` says where Phoenix got bars from before it listed the market. */
export type Bar = { time: number; open: number; high: number; low: number; close: number; source: string };

export async function markets(): Promise<Market[]> {
  const raw = await get<WireMarket[]>("/v1/view/exchange/markets");
  return raw.filter((market) => market.marketStatus === "active").map(parseMarket);
}

export async function traderState(authority: string): Promise<Subaccount[]> {
  const raw = await get<{ snapshot?: { subaccounts: WireSubaccount[] } }>(`/v1/trader/state/${authority}`);
  if (!raw.snapshot) return [];
  return raw.snapshot.subaccounts.map((sub) => ({
    index: sub.subaccountIndex,
    collateralUsd: Number(sub.collateral) / 1e6,
    spotSymbols: (sub.spotCollaterals ?? []).filter((spot) => BigInt(spot.balance) > 0n).map((spot) => spot.symbol),
    positions: (sub.positions ?? []).map((pos) => ({
      symbol: pos.symbol,
      baseLots: BigInt(pos.basePositionLots),
      entryPrice: Number(pos.entryPriceUsd),
      stopLossCount: pos.stopLossTriggers.length + pos.conditionalStopLossTriggers.length,
    })),
  }));
}

/** markPrices returns every market's current mark price in one request. */
export async function markPrices(): Promise<Map<string, number>> {
  const raw = await get<{ markets: { symbol: string; mark_price: number }[] }>("/v1/markets/stats/latest");
  return new Map(raw.markets.map((market) => [market.symbol, market.mark_price]));
}

/** candles returns mark-price bars in [fromMs, toMs), following Phoenix's pagination. */
export async function candles(symbol: string, timeframe: "15m" | "1h", fromMs: number, toMs: number): Promise<Bar[]> {
  const bars: Bar[] = [];
  let query = `timeframe=${timeframe}&from=${fromMs}&to=${toMs}`;
  for (let page = 0; page < 50; page++) {
    const raw = await get<{ bars: WireBar[]; page: { hasMore: boolean; nextCursor?: string } }>(`/v1/candles_v2/${symbol}?${query}`);
    for (const bar of raw.bars) {
      bars.push({ time: bar.time, open: bar.markOpen, high: bar.markHigh, low: bar.markLow, close: bar.markClose, source: bar.externalSource ?? "phoenix" });
    }
    if (!raw.page.hasMore || !raw.page.nextCursor) return bars;
    query = `cursor=${encodeURIComponent(raw.page.nextCursor)}`;
  }
  throw new Error(`candles ${symbol}: more than 50 pages; narrow the range`);
}

/** Calendar is Phoenix's market-hours file: New York local times per weekday plus dated overrides. */
export type Calendar = {
  id: string;
  weekly_schedule: Record<string, Record<string, { start: string; end: string }[]>>;
  date_overrides: Record<string, Record<string, { start: string; end: string }[]>>;
};

export async function calendar(uri: string): Promise<Calendar> {
  if (!uri.startsWith("https://phoenixcdn.trade/calendars/")) throw new Error(`calendar ${uri}: unexpected host`);
  const response = await fetch(uri, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`calendar ${uri}: http ${response.status}`);
  return (await response.json()) as Calendar;
}

async function get<T>(route: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${API}${route}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 404) throw new NotFoundError(route);
    if ((response.status === 429 || response.status >= 500) && attempt < RETRIES_MAX) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(8_000, 500 * 2 ** attempt) * (0.5 + Math.random())));
      continue;
    }
    if (!response.ok) throw new Error(`phoenix ${route}: http ${response.status}`);
    return (await response.json()) as T;
  }
}

/** NotFoundError means Phoenix has no such trader or market. */
export class NotFoundError extends Error {}

type WireMarket = {
  symbol: string;
  assetId: number;
  marketStatus: string;
  marketPubkey: string;
  splinePubkey: string;
  tickSize: number;
  baseLotsDecimals: number;
  maxLiquidationSizeBaseLots: string;
  isolatedOnly: boolean;
  leverageTiers: { maxLeverage: number }[];
  metadata: { assetClass?: string | null; calendar?: { calendarUri: string } | null };
};

type WireSubaccount = {
  subaccountIndex: number;
  collateral: string;
  spotCollaterals?: { symbol: string; balance: string }[];
  positions?: {
    symbol: string;
    basePositionLots: string;
    entryPriceUsd: string;
    stopLossTriggers: unknown[];
    conditionalStopLossTriggers: unknown[];
  }[];
};

type WireBar = { time: number; markOpen: number; markHigh: number; markLow: number; markClose: number; externalSource?: string };

function parseMarket(raw: WireMarket): Market {
  return {
    symbol: raw.symbol,
    assetId: raw.assetId,
    assetClass: raw.metadata.assetClass ?? "other",
    orderbook: raw.marketPubkey,
    spline: raw.splinePubkey,
    tickSize: raw.tickSize,
    baseLotsDecimals: raw.baseLotsDecimals,
    maxLeverage: raw.leverageTiers[0]?.maxLeverage ?? 1,
    maxLiquidationLots: BigInt(raw.maxLiquidationSizeBaseLots),
    isolatedOnly: raw.isolatedOnly,
    calendarUri: raw.metadata.calendar?.calendarUri ?? null,
  };
}
