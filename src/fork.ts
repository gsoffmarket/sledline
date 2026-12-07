// Fork: a LiteSVM instance seeded with mainnet Phoenix state, where a Sunday reopen can be forced and
// Phoenix's own programs decide what happens.
//
// How a reopen is forced, and why each step exists:
// 1. Phoenix and Hawkeye load from their mainnet programdata through the upgradeable loader, as on
//    mainnet. The clock is set first or LiteSVM treats them as not yet deployed.
// 2. LastRestartSlot mirrors mainnet: global config holds a restart interlock and the exchange refuses
//    liquidations unless the cluster's last restart matches what it acknowledged.
// 3. Each market prices from the median of several oracle feeds. On the fork every feed is handed to
//    a key we hold by rewriting its permission account and its slots in the perp asset map.
// 4. Phoenix rejects a feed more than one band from the median of the others, so prices walk to the
//    reopen level in steps of at most 4%. Every active market is republished on each step: liquidation
//    checks the marks of every market the trader and the counterparty maker reference, and refuses on
//    a stale one.
// 5. Makers requote at a real reopen. On the fork, every maker in each market's spline collection is
//    taken over and its curve moved to the reopen price, so liquidations have liquidity.
// 6. Liquidation on Phoenix is permissionless: any signer can send LiquidateViaMarketOrder, and the
//    program decides whether the position is liquidatable and how much to close.
//
// Nothing here touches mainnet. Every result is a fork result and is labelled as one.
import { createHash } from "node:crypto";
import { Clock, FailedTransactionMetadata, LiteSVM, TransactionMetadata } from "litesvm";
import {
  AccountRole, address, appendTransactionMessageInstructions, createTransactionMessage,
  generateKeyPairSigner, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, lamports, pipe,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners, type Address, type Instruction, type KeyPairSigner,
} from "@solana/kit";
import {
  buildHawkeyeViewLiquidationPriceIx, buildHawkeyeViewMarginIx, buildSetComputeUnitLimitIx, decodeHawkeyeReturnData,
  getPhoenixTraderSubaccountAddress, getTraderDecoder,
} from "@ellipsis-labs/rise";
import type { Market } from "./phoenix";
import type { RawAccount, SolanaRpc } from "./solana";

const PHOENIX = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";
const HAWKEYE = "RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj"; // gitleaks:allow (public program address)
const LOG_AUTHORITY = "GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS";
const GLOBAL_CONFIG = "2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ";
const PERP_ASSET_MAP = "2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC";
const GLOBAL_TRADER_INDEX = "HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK";
const ACTIVE_TRADER_BUFFER = "2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok";
const LAST_RESTART_SYSVAR = "SysvarLastRestartS1ot1111111111111111111111";

// Global config layout (Rise rust/accounts global_config.rs and observed mainnet data).
const GC_ORACLE_AUTHORITY = 72;
const GC_LIQUIDATION_KEY = 296;
const GC_SIZE = 2560;
// An oracle permission account stores the delegated feed key here.
const PERMISSION_FEED_KEY = 40;
// A key that repeats this often in the perp asset map is an oracle feed (it sits in every market).
const FEED_REPEATS_MIN = 10;
// Phoenix rejects a feed more than one band (5% on 20x markets) away from the median.
const PRICE_STEP_MAX = 1.04;
// About 35 bytes per price; 20 keeps an oracle update inside the 1232-byte transaction limit.
const ORACLE_BATCH_MAX = 20;
const LIQUIDATION_ROUNDS_MAX = 24;
const LIQUIDATION_SLIPPAGE = 0.05;
// Liquidations re-margin the trader and the maker across every market they hold, and oracle batches
// touch 20 markets; both pass the 200k default. Fees are free on the fork, so every transaction gets
// the maximum a mainnet transaction may request.
const COMPUTE_UNITS_MAX = 1_400_000;
// When a liquidation still runs out of compute, keepers send a smaller one; halve at most this often.
const LIQUIDATION_HALVINGS_MAX = 4;

const UPDATE_ORACLE_PRICES = disc("update_oracle_prices_with_ordering");
const UPDATE_SPLINE_PRICE = disc("update_spline_price");
const LIQUIDATE_VIA_MARKET_ORDER = disc("liquidate_via_market_order");

/** Margin is Hawkeye's view of one trader account, in USD. */
export type Margin = {
  tier: string;
  liquidatable: boolean;
  effectiveCollateral: number;
  maintenanceMargin: number;
  unrealizedPnl: number;
  positionCount: number;
};

/** Liquidation records one LiquidateViaMarketOrder sent on the fork and Phoenix's answer. */
export type Liquidation = {
  symbol: string;
  executed: boolean;
  outcome: string;
  logs: string[];
};

type Feed = { signer: KeyPairSigner; permission: Address };

/** Fork is one seeded LiteSVM instance for one Phoenix authority. */
export class Fork {
  readonly #vm: LiteSVM;
  readonly #keeper: KeyPairSigner;
  readonly #feeds: Feed[];
  readonly #authority: Address;
  readonly #markets: Map<string, Market>;
  readonly #liquidationKey: Uint8Array;
  readonly #makers: Map<string, Address[]>;
  readonly #prices: Map<string, number>;
  #oracleTimestampMs: bigint;

  private constructor(vm: LiteSVM, keeper: KeyPairSigner, feeds: Feed[], authority: Address, markets: Map<string, Market>, liquidationKey: Uint8Array, makers: Map<string, Address[]>, prices: Map<string, number>) {
    this.#vm = vm;
    this.#keeper = keeper;
    this.#feeds = feeds;
    this.#authority = authority;
    this.#markets = markets;
    this.#liquidationKey = liquidationKey;
    this.#makers = makers;
    this.#prices = new Map(prices);
    this.#oracleTimestampMs = BigInt(Date.now());
  }

  /**
   * open seeds a fork with everything a crash test of `authority` touches: Phoenix's programs and
   * global accounts, the trader's subaccounts, and the order books, splines and makers of every
   * market those subaccounts reference. `spotSymbols` names spot collateral, valued at the index of
   * the perp of the same symbol; `marks` must price every referenced market.
   */
  static async open(rpc: SolanaRpc, authority: string, subaccounts: number[], catalog: Market[], spotSymbols: string[], marks: Map<string, number>): Promise<Fork> {
    const vm = new LiteSVM();
    const [slot, restart] = await Promise.all([rpc.slot(), rpc.account(LAST_RESTART_SYSVAR)]);
    const now = BigInt(Math.floor(Date.now() / 1000));
    vm.setClock(new Clock(slot, now, 0n, 0n, now));
    vm.setLastRestartSlot(Buffer.from(restart.data).readBigUInt64LE(0));
    for (const id of [PHOENIX, HAWKEYE]) {
      const { program, programData } = await rpc.program(id);
      setAccount(vm, programData);
      setAccount(vm, program);
    }

    const traders = await Promise.all(subaccounts.map((index) => traderAddress(authority, index)));
    const globals = await rpc.accounts([GLOBAL_CONFIG, PERP_ASSET_MAP, GLOBAL_TRADER_INDEX, ACTIVE_TRADER_BUFFER, LOG_AUTHORITY, ...traders]);
    const byAddress = new Map(globals.map((account) => [account.address, account]));
    const config = byAddress.get(GLOBAL_CONFIG);
    const assetMap = byAddress.get(PERP_ASSET_MAP);
    if (!config || config.data.length !== GC_SIZE) throw new Error("global config has an unexpected layout; Phoenix may have upgraded");
    if (!assetMap) throw new Error("perp asset map missing on mainnet");
    for (const account of globals) setAccount(vm, account);
    const held = referencedMarkets(globals.filter((account) => traders.includes(account.address as Address)), catalog, spotSymbols);

    const keeper = await generateKeyPairSigner();
    vm.airdrop(keeper.address, lamports(100_000_000_000n));
    const feeds = await takeOverFeeds(vm, rpc, config, assetMap);
    const markets = new Map(held.map((market) => [market.symbol, market]));
    const makers = await seedMarkets(vm, rpc, held, keeper);

    const prices = new Map(catalog.flatMap((market) => (marks.has(market.symbol) ? [[market.symbol, marks.get(market.symbol)!] as const] : [])));
    const fork = new Fork(vm, keeper, feeds, address(authority), markets, config.data.slice(GC_LIQUIDATION_KEY, GC_LIQUIDATION_KEY + 32), makers, prices);
    // Seeding takes seconds while mainnet keeps producing slots. Move the clock past every slot we
    // copied so Phoenix never sees time run backwards.
    const settled = (await rpc.slot()) + 10n;
    const settledTs = BigInt(Math.floor(Date.now() / 1000)) + 5n;
    vm.setClock(new Clock(settled, settledTs, 0n, 0n, settledTs));
    vm.warpToSlot(settled);
    // The copied oracle prices are now older than Phoenix's staleness window, and Hawkeye refuses to
    // value spot collateral on a stale price. Republish today's marks so the fork starts where mainnet is.
    for (const market of held) if (!prices.has(market.symbol)) throw new Error(`no mark price for ${market.symbol}`);
    await fork.reopen(new Map(held.map((market) => [market.symbol, prices.get(market.symbol)!])));
    return fork;
  }

  /** held lists the markets seeded on this fork: every market the trader references, sized or not. */
  get held(): Market[] {
    return [...this.#markets.values()];
  }

  /** snapshot captures the whole fork so scenarios and fixes can rerun from the same state. */
  snapshot(): Uint8Array {
    return this.#vm.toBytes();
  }

  /** restored returns a fork on a fresh copy of `snapshot`, sharing this fork's keys. */
  restored(snapshot: Uint8Array): Fork {
    const fork = new Fork(LiteSVM.fromBytes(snapshot), this.#keeper, this.#feeds, this.#authority, this.#markets, this.#liquidationKey, this.#makers, this.#prices);
    fork.#oracleTimestampMs = this.#oracleTimestampMs;
    return fork;
  }

  async margin(subaccount: number): Promise<Margin> {
    const ix = buildHawkeyeViewMarginIx({ ...hawkeyeAccounts(), traderAccount: await traderAddress(this.#authority, subaccount) } as never);
    const view = decodeHawkeyeReturnData(await this.#simulate(ix as Instruction)) as HawkeyeMargin;
    return {
      tier: view.riskTier.label,
      liquidatable: view.isLiquidatable,
      effectiveCollateral: usd(view.effectiveCollateralQuoteLots),
      maintenanceMargin: usd(view.maintenanceMarginQuoteLots),
      unrealizedPnl: usd(view.unrealizedPnlQuoteLots),
      positionCount: view.positionCount,
    };
  }

  /** liquidationPrice is Hawkeye's liquidation price for one position, or null when none is in bounds. */
  async liquidationPrice(subaccount: number, symbol: string): Promise<{ mark: number; liquidation: number | null; status: string }> {
    const market = this.#market(symbol);
    const ix = buildHawkeyeViewLiquidationPriceIx({ ...hawkeyeAccounts(), traderAccount: await traderAddress(this.#authority, subaccount), assetId: market.assetId } as never);
    const view = decodeHawkeyeReturnData(await this.#simulate(ix as Instruction)) as HawkeyeLiquidationPrice;
    return {
      mark: ticksToUsd(view.markPriceTicks, market),
      liquidation: view.liquidationPriceTicks > 0n ? ticksToUsd(view.liquidationPriceTicks, market) : null,
      status: view.status.label,
    };
  }

  /**
   * reopen walks each market in `targets` from its current fork price to the target, republishing
   * every other market at its current price on each step, then has makers requote at the targets.
   */
  async reopen(targets: Map<string, number>): Promise<void> {
    const from = new Map([...targets.keys()].map((symbol) => [symbol, this.price(symbol)]));
    const steps = Math.max(1, ...[...targets].map(([symbol, to]) => Math.ceil(Math.abs(Math.log(to / from.get(symbol)!)) / Math.log(PRICE_STEP_MAX))));
    for (let step = 1; step <= steps; step++) {
      for (const [symbol, to] of targets) this.#prices.set(symbol, from.get(symbol)! * (to / from.get(symbol)!) ** (step / steps));
      await this.#publishPrices();
    }
    for (const [symbol, to] of targets) await this.#requote(this.#market(symbol), to);
  }

  /** price is the oracle price the fork last published for `symbol`. */
  price(symbol: string): number {
    const price = this.#prices.get(symbol);
    if (price === undefined) throw new Error(`${symbol} has no price on the fork`);
    return price;
  }

  /**
   * liquidate sends LiquidateViaMarketOrder for each position of the subaccount while Phoenix says the
   * account is liquidatable, and returns every attempt with Phoenix's answer.
   */
  async liquidate(subaccount: number, prices: Map<string, number>): Promise<Liquidation[]> {
    const trader = await traderAddress(this.#authority, subaccount);
    const attempts: Liquidation[] = [];
    for (let round = 0; round < LIQUIDATION_ROUNDS_MAX; round++) {
      if (!(await this.margin(subaccount)).liquidatable) return attempts;
      const held = [...this.#markets.values()].filter((market) => prices.has(market.symbol));
      let progressed = false;
      for (const market of held) {
        const attempt = await this.#liquidateOnce(trader, market, prices.get(market.symbol)!);
        if (attempt.outcome === "no position") continue;
        attempts.push(attempt);
        if (attempt.outcome === "underwater") return attempts;
        // Each liquidation changes the account; Phoenix decides afresh whether the next one is due.
        if (attempt.executed) {
          progressed = true;
          break;
        }
      }
      if (!progressed) return attempts;
    }
    return attempts;
  }

  /** creditCollateral adds USDC to a trader account, standing in for a deposit on the fork. */
  async creditCollateral(subaccount: number, amountUsd: number): Promise<void> {
    const trader = await traderAddress(this.#authority, subaccount);
    const account = this.#vm.getAccount(trader);
    if (!account.exists) throw new Error(`trader ${trader} is not on the fork`);
    const data = Buffer.from(account.data);
    const decoded = getTraderDecoder().decode(new Uint8Array(data)) as { state: { quoteLotCollateral: bigint | number | string } };
    const before = BigInt(decoded.state.quoteLotCollateral);
    const offset = findU64(data, before);
    data.writeBigUInt64LE(before + BigInt(Math.ceil(amountUsd * 1e6)), offset);
    this.#vm.setAccount({ ...account, address: trader, data: new Uint8Array(data) });
  }

  async #liquidateOnce(trader: Address, market: Market, price: number): Promise<Liquidation> {
    const data = Buffer.alloc(8 + 32 + 8 + 8 + 1 + 8);
    LIQUIDATE_VIA_MARKET_ORDER.copy(data, 0);
    Buffer.from(this.#liquidationKey).copy(data, 8);
    // Buy back shorts and sell longs within slippage of the forced price; Phoenix picks the side and
    // clamps the size to the position, so the limit is set on the side that needs it.
    const position = await this.#positionSide(trader, market);
    if (position === null) return { symbol: market.symbol, executed: false, outcome: "no position", logs: [] };
    const limit = price * (position === "short" ? 1 + LIQUIDATION_SLIPPAGE : 1 - LIQUIDATION_SLIPPAGE);
    data.writeBigUInt64LE(usdToTicks(limit, market), 48);
    // The tail is copied from keeper liquidations on mainnet: a zero byte, then u64 50.
    data.writeBigUInt64LE(50n, 57);
    const ix = {
      programAddress: address(PHOENIX),
      accounts: [
        { address: address(PHOENIX), role: AccountRole.READONLY },
        { address: address(LOG_AUTHORITY), role: AccountRole.READONLY },
        { address: address(GLOBAL_CONFIG), role: AccountRole.WRITABLE },
        { address: this.#keeper.address, role: AccountRole.WRITABLE_SIGNER, signer: this.#keeper } as never,
        { address: trader, role: AccountRole.WRITABLE },
        { address: trader, role: AccountRole.WRITABLE },
        { address: address(PERP_ASSET_MAP), role: AccountRole.WRITABLE },
        { address: address(GLOBAL_TRADER_INDEX), role: AccountRole.WRITABLE },
        { address: address(ACTIVE_TRADER_BUFFER), role: AccountRole.WRITABLE },
        { address: address(market.orderbook), role: AccountRole.WRITABLE },
        { address: address(market.spline), role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array(data.length),
    } satisfies Instruction;
    let size = market.maxLiquidationLots;
    for (let halving = 0; ; halving++) {
      data.writeBigUInt64LE(size, 40);
      ix.data.set(data);
      const result = await this.#trySend([ix]);
      const outcome = result.ok ? "liquidated" : liquidationRefusal(result.logs);
      if (outcome !== "compute limit" || halving === LIQUIDATION_HALVINGS_MAX || size < 2n) {
        return { symbol: market.symbol, executed: result.ok, outcome, logs: result.logs };
      }
      size /= 2n;
    }
  }

  async #positionSide(trader: Address, market: Market): Promise<"long" | "short" | null> {
    // Hawkeye reports the side as part of the liquidation-price view.
    const ix = buildHawkeyeViewLiquidationPriceIx({ ...hawkeyeAccounts(), traderAccount: trader, assetId: market.assetId } as never);
    const view = decodeHawkeyeReturnData(await this.#simulate(ix as Instruction)) as HawkeyeLiquidationPrice;
    return view.side.label === "long" || view.side.label === "short" ? view.side.label : null;
  }

  // Only some makers in a collection are quoting at any moment; Phoenix says which by refusing the rest.
  // At a real reopen every maker requotes. Makers left at Friday's price make liquidation walk stale
  // curves until it runs out of compute, so every active maker moves; inactive ones refuse and stay.
  async #requote(market: Market, price: number): Promise<void> {
    let requoted = 0;
    for (const maker of this.#makers.get(market.symbol) ?? []) {
      if ((await this.#trySend([this.#requoteIx(market, maker, price)])).ok) requoted++;
    }
    if (requoted === 0) throw new Error(`no active spline maker could requote ${market.symbol}`);
  }

  #requoteIx(market: Market, maker: Address, price: number): Instruction {
    return {
      programAddress: address(PHOENIX),
      accounts: [
        { address: address(PHOENIX), role: AccountRole.READONLY },
        { address: address(LOG_AUTHORITY), role: AccountRole.READONLY },
        { address: this.#keeper.address, role: AccountRole.READONLY_SIGNER, signer: this.#keeper } as never,
        { address: maker, role: AccountRole.READONLY },
        { address: address(market.spline), role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array(Buffer.concat([UPDATE_SPLINE_PRICE, u64(usdToTicks(price, market)), Buffer.from([0, 1])])),
    };
  }

  #market(symbol: string): Market {
    const market = this.#markets.get(symbol);
    if (!market) throw new Error(`market ${symbol} was not seeded on this fork`);
    return market;
  }

  async #simulate(ix: Instruction): Promise<Uint8Array> {
    const tx = await this.#transaction([ix]);
    const result = this.#vm.simulateTransaction(tx as never);
    if (result instanceof FailedTransactionMetadata) {
      throw new Error(`hawkeye view failed on the fork: ${result.meta().logs().slice(-3).join(" | ")}`);
    }
    return result.meta().returnData().data();
  }

  async #publishPrices(): Promise<void> {
    const prices = [...this.#prices].map(([symbol, price]) => ({ symbol, price }));
    for (const feed of this.#feeds) {
      for (let i = 0; i < prices.length; i += ORACLE_BATCH_MAX) {
        this.#oracleTimestampMs += 1n;
        await this.#send([oracleUpdateIx(feed, prices.slice(i, i + ORACLE_BATCH_MAX), this.#oracleTimestampMs)]);
      }
    }
  }

  async #send(ixs: Instruction[]): Promise<void> {
    const result = await this.#trySend(ixs);
    if (!result.ok) throw new Error(`fork transaction failed: ${result.logs.slice(-4).join(" | ")}`);
  }

  async #trySend(ixs: Instruction[]): Promise<{ ok: boolean; logs: string[] }> {
    const result = this.#vm.sendTransaction((await this.#transaction(ixs)) as never);
    this.#vm.expireBlockhash();
    if (result instanceof TransactionMetadata) return { ok: true, logs: result.logs() };
    return { ok: false, logs: result.meta().logs() };
  }

  // The keeper pays every fee; other signers ride on their instruction's account metas.
  #transaction(ixs: Instruction[]) {
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(this.#keeper, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: this.#vm.latestBlockhash() as never, lastValidBlockHeight: 1n << 62n }, m),
      (m) => appendTransactionMessageInstructions([buildSetComputeUnitLimitIx(COMPUTE_UNITS_MAX) as Instruction, ...ixs], m),
    );
    return signTransactionMessageWithSigners(message);
  }
}

/**
 * referencedMarkets lists every market whose price Phoenix checks for these trader accounts. That is
 * more than the open positions: a closed position leaves a zero-size entry in the trader's position
 * map, and liquidation still refuses to run while that market's mark is stale.
 */
function referencedMarkets(traders: RawAccount[], catalog: Market[], spotSymbols: string[]): Market[] {
  const assetIds = new Set<number>();
  for (const trader of traders) {
    const decoded = getTraderDecoder().decode(trader.data) as { positions: { entries: { key: bigint | number }[] } };
    for (const entry of decoded.positions.entries) assetIds.add(Number(entry.key));
  }
  return catalog.filter((market) => assetIds.has(market.assetId) || spotSymbols.includes(market.symbol));
}

/**
 * takeOverFeeds finds every oracle feed in the perp asset map, hands each to a fresh key on the fork,
 * and returns the keys with their permission accounts.
 */
async function takeOverFeeds(vm: LiteSVM, rpc: SolanaRpc, config: RawAccount, assetMap: RawAccount): Promise<Feed[]> {
  const oracleAuthority = config.data.slice(GC_ORACLE_AUTHORITY, GC_ORACLE_AUTHORITY + 32);
  const map = Buffer.from(assetMap.data);
  const counts = new Map<string, number>();
  for (let offset = 0; offset + 32 <= map.length; offset += 8) {
    const window = map.subarray(offset, offset + 32);
    if (window.every((byte) => byte === 0)) continue;
    const key = window.toString("hex");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const candidates = [...counts].filter(([, count]) => count >= FEED_REPEATS_MIN).map(([key]) => Buffer.from(key, "hex"));
  const permissions = await Promise.all(candidates.map(async (key) => {
    const [pda] = await getProgramDerivedAddress({ programAddress: address(PHOENIX), seeds: ["permission", oracleAuthority, key] });
    return pda;
  }));
  const existing = new Map((await rpc.accounts(permissions)).map((account) => [account.address, account]));

  const feeds: Feed[] = [];
  for (const [i, key] of candidates.entries()) {
    const permission = existing.get(permissions[i]);
    if (!permission || permission.owner !== PHOENIX) continue;
    if (!Buffer.from(permission.data.subarray(PERMISSION_FEED_KEY, PERMISSION_FEED_KEY + 32)).equals(key)) continue;
    const signer = await generateKeyPairSigner();
    vm.airdrop(signer.address, lamports(1_000_000_000n));
    const ours = Buffer.from(getAddressEncoder().encode(signer.address));
    const permissionData = Buffer.from(permission.data);
    ours.copy(permissionData, PERMISSION_FEED_KEY);
    setAccount(vm, { ...permission, data: new Uint8Array(permissionData) });
    for (let at = map.indexOf(key); at !== -1; at = map.indexOf(key, at + 32)) ours.copy(map, at);
    feeds.push({ signer, permission: address(permission.address) });
  }
  if (feeds.length < 3) throw new Error(`found ${feeds.length} oracle feeds; need a majority of the median to force a price`);
  setAccount(vm, { ...assetMap, data: new Uint8Array(map) });
  return feeds;
}

/**
 * seedMarkets copies each held market's order book and spline collection, plus every spline maker,
 * whose authority is handed to `keeper` so it can requote at the reopen. Makers are returned
 * best-capitalised first.
 */
async function seedMarkets(vm: LiteSVM, rpc: SolanaRpc, held: Market[], keeper: KeyPairSigner): Promise<Map<string, Address[]>> {
  const makers = new Map<string, Address[]>();
  const books = await rpc.accounts(held.flatMap((market) => [market.orderbook, market.spline]));
  for (const account of books) setAccount(vm, account);
  for (const market of held) {
    const spline = books.find((account) => account.address === market.spline);
    if (!spline) throw new Error(`spline collection ${market.spline} for ${market.symbol} missing on mainnet`);
    const candidates = await rpc.accounts(phoenixKeysIn(spline.data, market));
    const traders = candidates.filter((account) => account.owner === PHOENIX).flatMap((account) => {
      try {
        const trader = getTraderDecoder().decode(account.data) as { authority: string; state: { quoteLotCollateral: bigint | number | string } };
        return [{ account, authority: trader.authority, collateral: BigInt(trader.state.quoteLotCollateral) }];
      } catch {
        return [];
      }
    });
    if (traders.length === 0) throw new Error(`no spline maker found for ${market.symbol}`);
    traders.sort((a, b) => (b.collateral > a.collateral ? 1 : b.collateral < a.collateral ? -1 : 0));
    const ours = Buffer.from(getAddressEncoder().encode(keeper.address));
    for (const trader of traders) {
      const theirs = Buffer.from(getAddressEncoder().encode(address(trader.authority)));
      const data = Buffer.from(trader.account.data);
      for (let at = data.indexOf(theirs); at !== -1; at = data.indexOf(theirs, at + 32)) ours.copy(data, at);
      setAccount(vm, { ...trader.account, data: new Uint8Array(data) });
    }
    makers.set(market.symbol, traders.map((trader) => address(trader.account.address)));
  }
  return makers;
}

function phoenixKeysIn(data: Uint8Array, market: Market): string[] {
  const decoder = getAddressDecoder();
  const keys = new Set<string>();
  for (let offset = 0; offset + 32 <= data.length; offset += 8) {
    const window = data.subarray(offset, offset + 32);
    if (new Set(window).size < 20) continue;
    const key = decoder.decode(window);
    if (key !== market.orderbook) keys.add(key);
  }
  return [...keys];
}

function oracleUpdateIx(feed: Feed, prices: { symbol: string; price: number }[], timestampMs: bigint): Instruction {
  const updates = prices.map(({ symbol, price }) => {
    const id = Buffer.alloc(16);
    id.write(symbol);
    const value = u64(BigInt(Math.round(price * 1e4)));
    const decimals = Buffer.from([4]);
    return Buffer.concat([id, Buffer.from([1]), value, decimals, value, decimals]);
  });
  const count = Buffer.alloc(4);
  count.writeUInt32LE(updates.length);
  return {
    programAddress: address(PHOENIX),
    accounts: [
      { address: address(PHOENIX), role: AccountRole.READONLY },
      { address: address(LOG_AUTHORITY), role: AccountRole.READONLY },
      { address: address(GLOBAL_CONFIG), role: AccountRole.READONLY },
      { address: feed.signer.address, role: AccountRole.READONLY_SIGNER, signer: feed.signer } as never,
      { address: feed.permission, role: AccountRole.WRITABLE },
      { address: address(PERP_ASSET_MAP), role: AccountRole.WRITABLE },
    ],
    data: new Uint8Array(Buffer.concat([UPDATE_ORACLE_PRICES, u64(timestampMs), count, ...updates, Buffer.from([0])])),
  };
}

function liquidationRefusal(logs: string[]): string {
  const text = logs.join("\n");
  if (text.includes("LiquidationLiquidateeUnderwater")) return "underwater";
  if (text.includes("LiquidationPositionNotLiquidatable")) return "not liquidatable";
  if (text.includes("OrderIocMinimumNotMet")) return "no liquidity";
  if (text.includes("exceeded CUs meter")) return "compute limit";
  return "refused";
}

type HawkeyeLabel = { label: string };
type HawkeyeMargin = {
  riskTier: HawkeyeLabel;
  isLiquidatable: boolean;
  effectiveCollateralQuoteLots: bigint;
  maintenanceMarginQuoteLots: bigint;
  unrealizedPnlQuoteLots: bigint;
  positionCount: number;
};
type HawkeyeLiquidationPrice = { status: HawkeyeLabel; side: HawkeyeLabel; liquidationPriceTicks: bigint; markPriceTicks: bigint };

function hawkeyeAccounts() {
  return {
    phoenixProgramAddress: address(PHOENIX),
    globalConfigurationAddress: address(GLOBAL_CONFIG),
    globalTraderIndex: [address(GLOBAL_TRADER_INDEX)],
    activeTraderBuffer: [address(ACTIVE_TRADER_BUFFER)],
    perpAssetMap: address(PERP_ASSET_MAP),
  };
}

export async function traderAddress(authority: string, subaccount: number): Promise<Address> {
  return (await getPhoenixTraderSubaccountAddress({ authority: address(authority), traderPdaIndex: 0, subaccountIndex: subaccount } as never)) as Address;
}

function setAccount(vm: LiteSVM, account: RawAccount): void {
  vm.setAccount({
    address: address(account.address),
    lamports: lamports(account.lamports),
    programAddress: address(account.owner),
    executable: account.executable,
    space: BigInt(account.data.length),
    data: account.data,
  } as never);
}

/** ticksToUsd converts a Phoenix price in ticks to USD per base unit. */
export function ticksToUsd(ticks: bigint, market: Market): number {
  return (Number(ticks) * market.tickSize * 10 ** market.baseLotsDecimals) / 1e6;
}

export function usdToTicks(price: number, market: Market): bigint {
  return BigInt(Math.round((price * 1e6) / (market.tickSize * 10 ** market.baseLotsDecimals)));
}

function usd(quoteLots: bigint): number {
  return Number(quoteLots) / 1e6;
}

function u64(value: bigint): Buffer {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(value);
  return buffer;
}

function findU64(data: Buffer, value: bigint): number {
  const needle = u64(value);
  const at = data.indexOf(needle);
  if (at === -1 || data.indexOf(needle, at + 1) !== -1) throw new Error("trader collateral field is not uniquely locatable");
  return at;
}

function disc(name: string): Buffer {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}
