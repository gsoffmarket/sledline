# Operations

## Run

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Mainnet RPC used to seed forks and build deposits. Must be https. |
| `PROGRAM_CACHE_DIR` | `$TMPDIR/sledline-programs` | Where Phoenix and Hawkeye binaries are cached by deployment slot. |

The server needs Node 22+, about 1 GB of memory per concurrent crash test, and a platform that can load LiteSVM's native addon (linux-x64-gnu, darwin-arm64 and others ship prebuilt). Route handlers run for up to 300 seconds.

## Deploy and roll back

Deploy the repository as a Node app (`pnpm build`, `pnpm start`). To roll back, redeploy the previous commit. The app is stateless, so a rollback does not migrate anything.

## Logs

Structured JSON on stdout, one line per event: `crash.start`, `crash.done` (with `durationMs`), `crash.failed` (with `code`) and `fix.build_failed`. Each carries a `requestId`, which is also returned in the `x-request-id` header. Wallet addresses are never logged.

## Is it working for users

- The share of `crash.failed` events among `crash.start` events. `fork-failed` usually means the RPC is rate-limiting.
- `durationMs` on `crash.done`. Typical runs take 30 to 50 seconds on the public RPC.
- 429 responses from `/api/v1/crash`, which mean demand exceeds the two concurrent runs.

## Likely incidents

- **Public RPC rate limits.** Runs slow down, then fail with `fork-failed`. Set `SOLANA_RPC_URL` to a dedicated endpoint.
- **Phoenix upgrades its program.** The program cache keys on the deployment slot, so the new binary loads automatically. If the global config layout changes, `Fork.open` fails with "global config has an unexpected layout". Check the offsets in `src/fork.ts` against the new program.
- **Phoenix API changes shape.** Parsing in `src/phoenix.ts` fails at the boundary. Update the wire types there.
- **A deposit is built wrong.** Every deposit is simulated on mainnet before the wallet sees it, and a failed simulation is shown instead of a sign button. To stop deposits entirely, remove the fix route and redeploy. No keys need revoking, because Sledline holds none.
