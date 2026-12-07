// Deposit adapter: builds the real mainnet fix, a USDC deposit into one Phoenix subaccount, as an
// unsigned transaction the trader's own wallet signs and sends. Sledline never holds a key. The
// transaction is simulated on mainnet first so the trader sees whether Phoenix will accept it.
import { createPhoenixClient } from "@ellipsis-labs/rise";
import {
  address, appendTransactionMessageInstructions, compileTransaction, createTransactionMessage,
  getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash, type Blockhash, type Instruction,
} from "@solana/kit";
import type { SolanaRpc } from "./solana";

const USDC_DECIMALS = 6;

/** DepositTransaction is an unsigned deposit and what mainnet said when it was simulated. */
export type DepositTransaction = {
  transaction: string;
  lastValidBlockHeight: number;
  simulation: { ok: true } | { ok: false; error: string; logs: string[] };
};

/** buildDeposit builds a deposit of `amountUsd` USDC from `authority` into its subaccount. */
export async function buildDeposit(rpc: SolanaRpc, rpcUrl: string, authority: string, subaccount: number, amountUsd: number): Promise<DepositTransaction> {
  const client = createPhoenixClient({ rpcUrl, ws: false });
  try {
    const { instructions } = await client.ixs.buildDepositIxs({
      authority: address(authority),
      amount: BigInt(Math.round(amountUsd * 10 ** USDC_DECIMALS)),
      traderSubaccountIndex: subaccount,
    } as never);
    const { value: latest } = await rpc.call<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(authority), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: latest.blockhash as Blockhash, lastValidBlockHeight: BigInt(latest.lastValidBlockHeight) }, m),
      (m) => appendTransactionMessageInstructions(instructions as unknown as Instruction[], m),
    );
    const transaction = getBase64EncodedWireTransaction(compileTransaction(message));
    const { value: simulated } = await rpc.call<{ value: { err: unknown; logs: string[] | null } }>("simulateTransaction", [
      transaction,
      { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" },
    ]);
    const simulation = simulated.err === null ? { ok: true as const } : { ok: false as const, error: JSON.stringify(simulated.err), logs: simulated.logs ?? [] };
    return { transaction, lastValidBlockHeight: latest.lastValidBlockHeight, simulation };
  } finally {
    client.dispose();
  }
}
