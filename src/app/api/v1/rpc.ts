// Server configuration for the API routes, read and validated once when the server loads them.
import os from "node:os";
import path from "node:path";
import { SolanaRpc } from "@/solana";

/** RPC_URL is the Solana RPC the routes read mainnet from; the public endpoint unless overridden. */
export const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
if (!RPC_URL.startsWith("https://")) throw new Error("SOLANA_RPC_URL must be an https URL");

/** rpc is shared so program binaries are cached once per server. */
export const rpc = new SolanaRpc(RPC_URL, process.env.PROGRAM_CACHE_DIR ?? path.join(os.tmpdir(), "sledline-programs"));
