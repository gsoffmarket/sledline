// Builds the mainnet fix as an unsigned transaction for the trader's wallet to sign. The server
// never signs; it only assembles Phoenix's deposit instructions and simulates them.
import os from "node:os";
import path from "node:path";
import { isAddress } from "@solana/kit";
import { buildDeposit } from "@/deposit";
import { SolanaRpc } from "@/solana";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AMOUNT_MAX_USD = 10_000_000;
const SUBACCOUNT_MAX = 255;
const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const rpc = new SolanaRpc(RPC_URL, process.env.PROGRAM_CACHE_DIR ?? path.join(os.tmpdir(), "sledline-programs"));

export async function POST(request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { wallet?: unknown; subaccount?: unknown; amountUsd?: unknown } | null;
  const wallet = typeof body?.wallet === "string" ? body.wallet : "";
  const { subaccount, amountUsd } = body ?? {};
  if (!isAddress(wallet)) return problem(400, "invalid-wallet", "Wallet must be a Solana address");
  if (!Number.isInteger(subaccount) || (subaccount as number) < 0 || (subaccount as number) > SUBACCOUNT_MAX) return problem(400, "invalid-subaccount", "Subaccount must be an integer from 0 to 255");
  if (typeof amountUsd !== "number" || !(amountUsd > 0) || amountUsd > AMOUNT_MAX_USD) return problem(400, "invalid-amount", "Amount must be a positive number of USDC");
  try {
    return Response.json(await buildDeposit(rpc, RPC_URL, wallet, subaccount as number, amountUsd), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.log(JSON.stringify({ at: new Date().toISOString(), event: "fix.build_failed", error: String(error) }));
    return problem(502, "build-failed", "Could not build the deposit; try again");
  }
}

function problem(status: number, code: string, title: string): Response {
  return Response.json({ type: "about:blank", title, status, code }, { status, headers: { "content-type": "application/problem+json" } });
}
