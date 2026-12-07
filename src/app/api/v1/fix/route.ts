// Builds the mainnet fix as an unsigned transaction for the trader's wallet to sign. The server
// never signs; it only assembles Phoenix's deposit instructions and simulates them.
import { isAddress } from "@solana/kit";
import { buildDeposit } from "@/deposit";
import { RPC_URL, rpc } from "../rpc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// USDC has 6 decimals; amounts cross the API as integer micro-USDC so no float touches money.
const AMOUNT_MAX_MICRO_USDC = 10_000_000n * 1_000_000n;
const SUBACCOUNT_MAX = 255;

export async function POST(request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { wallet?: unknown; subaccount?: unknown; amountMicroUsdc?: unknown } | null;
  const wallet = typeof body?.wallet === "string" ? body.wallet : "";
  const { subaccount } = body ?? {};
  const amount = typeof body?.amountMicroUsdc === "string" && /^[1-9][0-9]{0,15}$/.test(body.amountMicroUsdc) ? BigInt(body.amountMicroUsdc) : 0n;
  if (!isAddress(wallet)) return problem(400, "invalid-wallet", "Wallet must be a Solana address");
  if (!Number.isInteger(subaccount) || (subaccount as number) < 0 || (subaccount as number) > SUBACCOUNT_MAX) return problem(400, "invalid-subaccount", "Subaccount must be an integer from 0 to 255");
  if (amount === 0n || amount > AMOUNT_MAX_MICRO_USDC) return problem(400, "invalid-amount", "amountMicroUsdc must be a positive integer string of at most 10M USDC");
  try {
    return Response.json(await buildDeposit(rpc, RPC_URL, wallet, subaccount as number, amount), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.log(JSON.stringify({ at: new Date().toISOString(), event: "fix.build_failed", error: String(error) }));
    return problem(502, "build-failed", "Could not build the deposit; try again");
  }
}

function problem(status: number, code: string, title: string): Response {
  return Response.json({ type: "about:blank", title, status, code }, { status, headers: { "content-type": "application/problem+json" } });
}
