// Runs the crash test for one wallet from the command line and prints the report as JSON.
//
//   pnpm crash <authority>
import { crashTest } from "../src/crash";
import { SolanaRpc } from "../src/solana";

const [authority] = process.argv.slice(2);
if (!authority) throw new Error("usage: pnpm crash <authority>");

const rpc = new SolanaRpc(process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com", ".cache/programs");
const started = performance.now();
const report = await crashTest(rpc, authority, (stage) => console.error(`${Math.round(performance.now() - started)} ms  ${stage}`));
console.log(JSON.stringify(report, null, 2));
