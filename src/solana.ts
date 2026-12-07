// Mainnet RPC adapter. Sledline runs on the public Solana RPC, which rate-limits hard, so every read is
// batched, retried with backoff and jitter on 429/5xx, and program binaries are cached on disk keyed by
// their deployment slot (they are ~4 MB and change rarely).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getAddressDecoder } from "@solana/kit";

const TIMEOUT_MS = 20_000;
const RETRIES_MAX = 6;
const BATCH_MAX = 100;
const UPGRADEABLE_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const PROGRAMDATA_HEADER_BYTES = 45;

/** RawAccount is an account exactly as mainnet stores it. */
export type RawAccount = {
  address: string;
  lamports: bigint;
  owner: string;
  executable: boolean;
  data: Uint8Array;
};

/** SolanaRpc reads mainnet state for seeding forks. */
export class SolanaRpc {
  readonly #url: string;
  readonly #cacheDir: string;

  constructor(url: string, cacheDir: string) {
    this.#url = url;
    this.#cacheDir = cacheDir;
  }

  async call<T>(method: string, params: unknown[]): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(this.#url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).catch((error: Error) => error);
      const retryable = response instanceof Error || response.status === 429 || response.status >= 500;
      if (retryable && attempt < RETRIES_MAX) {
        await sleep(Math.min(8_000, 400 * 2 ** attempt) * (0.5 + Math.random()));
        continue;
      }
      if (response instanceof Error) throw new Error(`rpc ${method}: ${response.message}`);
      if (!response.ok) throw new Error(`rpc ${method}: http ${response.status}`);
      const body = (await response.json()) as { result?: T; error?: { message: string } };
      if (body.error) throw new Error(`rpc ${method}: ${body.error.message}`);
      return body.result as T;
    }
  }

  async slot(): Promise<bigint> {
    return BigInt(await this.call<number>("getSlot", [{ commitment: "confirmed" }]));
  }

  /** accounts returns the accounts that exist, in batches of 100 per request. */
  async accounts(addresses: readonly string[]): Promise<RawAccount[]> {
    const found: RawAccount[] = [];
    for (let i = 0; i < addresses.length; i += BATCH_MAX) {
      const batch = addresses.slice(i, i + BATCH_MAX);
      const { value } = await this.call<{ value: (WireAccount | null)[] }>("getMultipleAccounts", [
        batch,
        { encoding: "base64", commitment: "confirmed" },
      ]);
      value.forEach((account, j) => {
        if (account) found.push(parseAccount(batch[j], account));
      });
    }
    return found;
  }

  async account(address: string): Promise<RawAccount> {
    const [account] = await this.accounts([address]);
    if (!account) throw new Error(`account ${address} does not exist on mainnet`);
    return account;
  }

  /**
   * program returns an upgradeable program's account and its programdata account. The programdata is
   * served from disk when its deployment slot has not changed.
   */
  async program(programAddress: string): Promise<{ program: RawAccount; programData: RawAccount }> {
    const program = await this.account(programAddress);
    if (program.owner !== UPGRADEABLE_LOADER) throw new Error(`${programAddress} is not an upgradeable program`);
    const programDataAddress = getAddressDecoder().decode(program.data.subarray(4, 36));
    const { value: header } = await this.call<{ value: WireAccount }>("getAccountInfo", [
      programDataAddress,
      { encoding: "base64", dataSlice: { offset: 0, length: PROGRAMDATA_HEADER_BYTES } },
    ]);
    const deploySlot = Buffer.from(header.data[0], "base64").readBigUInt64LE(4);
    const file = path.join(this.#cacheDir, `${programDataAddress}-${deploySlot}.bin`);
    const cached = await readFile(file).catch(() => null);
    if (cached) {
      return { program, programData: { address: programDataAddress, lamports: BigInt(header.lamports), owner: UPGRADEABLE_LOADER, executable: false, data: new Uint8Array(cached) } };
    }
    const programData = await this.account(programDataAddress);
    await mkdir(this.#cacheDir, { recursive: true });
    await writeFile(file, programData.data);
    return { program, programData };
  }
}

type WireAccount = { lamports: number; owner: string; executable: boolean; data: [string, string] };

function parseAccount(address: string, wire: WireAccount): RawAccount {
  return {
    address,
    lamports: BigInt(wire.lamports),
    owner: wire.owner,
    executable: wire.executable,
    data: new Uint8Array(Buffer.from(wire.data[0], "base64")),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
