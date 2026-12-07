// Streams a crash test as newline-delimited JSON: one {"type":"stage"} line per stage, then a single
// {"type":"report"} or {"type":"error"} line. A fork costs seconds of CPU and a few hundred MB, so
// runs are capped globally and per client.
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { isAddress } from "@solana/kit";
import { crashTest, NoClosingExposureError } from "@/crash";
import { NotFoundError } from "@/phoenix";
import { SolanaRpc } from "@/solana";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const RUNS_MAX = 2;
const RETRY_AFTER_S = 30;
const rpc = new SolanaRpc(rpcUrl(), process.env.PROGRAM_CACHE_DIR ?? path.join(os.tmpdir(), "sledline-programs"));
const running = new Set<string>();

export async function GET(request: Request): Promise<Response> {
  const requestId = randomUUID();
  const authority = new URL(request.url).searchParams.get("wallet")?.trim() ?? "";
  if (!isAddress(authority)) return problem(400, "invalid-wallet", "Wallet must be a Solana address");
  const client = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (running.size >= RUNS_MAX || running.has(client)) {
    return problem(429, "busy", "Crash tests are running for other traders; try again shortly", { "retry-after": String(RETRY_AFTER_S) });
  }
  running.add(client);
  const started = performance.now();
  log({ requestId, event: "crash.start" });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (line: object) => controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
      try {
        const report = await crashTest(rpc, authority, (stage) => send({ type: "stage", stage, atMs: Math.round(performance.now() - started) }));
        send({ type: "report", report });
        log({ requestId, event: "crash.done", durationMs: Math.round(performance.now() - started), subaccounts: report.accounts.length });
      } catch (error) {
        const code = error instanceof NotFoundError ? "no-phoenix-account" : error instanceof NoClosingExposureError ? "no-closing-exposure" : "fork-failed";
        send({ type: "error", code });
        log({ requestId, event: "crash.failed", code, error: code === "fork-failed" ? String(error) : undefined });
      } finally {
        running.delete(client);
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-request-id": requestId } });
}

function problem(status: number, code: string, title: string, headers: Record<string, string> = {}): Response {
  return Response.json({ type: "about:blank", title, status, code }, { status, headers: { "content-type": "application/problem+json", ...headers } });
}

// Wallets are public addresses, but a log of who was crash-tested is still a target list; they stay out.
function log(entry: Record<string, unknown>): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));
}

function rpcUrl(): string {
  const url = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
  if (!/^https:\/\//.test(url)) throw new Error("SOLANA_RPC_URL must be an https URL");
  return url;
}
