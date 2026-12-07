// Crash-tests one Phoenix account from the command line: every market that closes for the weekend
// reopens `gap` against the side held, and Phoenix's program on a mainnet fork decides what happens.
//
//   pnpm crash <authority> [gap]       gap is a fraction, default 0.1
//   FULL=1 pnpm crash ...              print full program logs for refused liquidations
import { Fork } from "../src/fork";
import { markets, markPrices, traderState } from "../src/phoenix";
import { SolanaRpc } from "../src/solana";

const [authority, gapArg = "0.1"] = process.argv.slice(2);
if (!authority) throw new Error("usage: pnpm crash <authority> [gap]");
const gap = Number(gapArg);
if (!(gap > 0 && gap < 1)) throw new Error(`gap must be a fraction between 0 and 1, got ${gapArg}`);

const rpc = new SolanaRpc(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", ".cache/programs");
const [catalog, subaccounts, marks] = await Promise.all([markets(), traderState(authority), markPrices()]);
const cross = subaccounts.find((sub) => sub.index === 0);
if (!cross) throw new Error(`${authority} has no Phoenix cross-margin account`);

let started = performance.now();
const fork = await Fork.open(rpc, authority, [0], catalog, cross.spotSymbols, marks);
console.log(`fork seeded in ${Math.round(performance.now() - started)} ms`);
const before = await fork.margin(0);
console.log("before", before);

const closing = new Set(catalog.filter((market) => market.calendarUri).map((market) => market.symbol));
const targets = new Map<string, number>();
for (const position of cross.positions) {
  if (!closing.has(position.symbol)) continue;
  const against = position.baseLots > 0n ? -gap : gap;
  targets.set(position.symbol, fork.price(position.symbol) * (1 + against));
}
started = performance.now();
await fork.reopen(targets);
console.log(`reopen forced in ${Math.round(performance.now() - started)} ms`);
console.log("after reopen", await fork.margin(0));

const prices = new Map(fork.held.map((market) => [market.symbol, fork.price(market.symbol)]));
for (const attempt of await fork.liquidate(0, prices)) {
  const detail = attempt.executed ? "" : process.env.FULL ? `\n${attempt.logs.join("\n")}` : "";
  console.log(`liquidation ${attempt.symbol}: ${attempt.outcome}${detail}`);
}
console.log("after liquidations", await fork.margin(0));
console.log("fork result (LiteSVM mainnet fork); nothing was sent to mainnet");
