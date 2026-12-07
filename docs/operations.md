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
| `CRASH_RUNS_MAX` | `2` | Crash tests allowed at once. Each one peaks near 600 MB. |
| `SLEDLINE_API_ORIGIN` | unset | Build-time, on the web host only. When set, `/api/v1/*` is proxied to this https origin instead of running here. |

The server needs Node 22+, about 600 MB of memory per concurrent crash test (measured peak 580 MB), and a platform that can load LiteSVM's native addon (linux-x64-gnu, darwin-arm64 and others ship prebuilt). Route handlers run for up to 300 seconds.

## Deploy and roll back

The live app runs entirely on Vercel: the page from its CDN and both API routes as 300-second Node functions, deployed from `main`. Each crash test gets its own function, so concurrent traders do not queue behind one server. To roll back, promote the previous deployment in Vercel. The app is stateless, so a rollback migrates nothing.

A container for a VPS is kept ready as a fallback, for example if Vercel's function limits start to bite. On the shared VPS it stays inside `~/sledline` with its own Compose project (`deploy/compose.yml`). It is capped at 1 GB of memory and 1.5 CPUs, runs one crash test at a time, and has a raised OOM score so the kernel kills it before any neighbour. Its port is bound only on the gateway of the shared reverse proxy's network.

To switch the API over, start the container, add the reverse-proxy block below, then set `SLEDLINE_API_ORIGIN` on Vercel to the VPS's https origin and redeploy. Vercel keeps serving the page and proxies `/api/v1` to the VPS. Unsetting the variable and redeploying switches back.

The image is built on a workstation, not on the VPS, because `next build` on a host with little free memory invites the OOM killer:

```bash
tag=$(git rev-parse --short HEAD)
docker build --platform linux/amd64 -t sledline:$tag .
docker save sledline:$tag | gzip | ssh $VPS 'gunzip | docker load'
scp deploy/compose.yml $VPS:sledline/compose.yml
ssh $VPS "cd sledline && echo SLEDLINE_TAG=$tag > .env && docker compose up -d"
```

On the VPS, to roll back, write the previous tag to `~/sledline/.env` and run `docker compose up -d` again. Old images stay loaded until removed with `docker image rm sledline:<tag>`.

The reverse proxy needs one site block that points the public hostname at the bound port, `reverse_proxy 172.18.0.1:8730`, with `flush_interval -1` so the crash-test stream is not buffered.

Anywhere else, the repository also runs as a plain Node app (`pnpm build`, `pnpm start`) or as the same image with `docker run -p 3000:3000`.

## Logs

In Vercel's function logs, or on the VPS with `ssh $VPS 'cd sledline && docker compose logs -f app'`. Structured JSON on stdout, one line per event: `crash.start`, `crash.done` (with `durationMs`), `crash.failed` (with `code`) and `fix.build_failed`. Each carries a `requestId`, which is also returned in the `x-request-id` header. Wallet addresses are never logged.

## Is it working for users

- The share of `crash.failed` events among `crash.start` events. `fork-failed` usually means the RPC is rate-limiting.
- `durationMs` on `crash.done`. Typical runs take 30 to 50 seconds on the public RPC.
- 429 responses from `/api/v1/crash`, which mean demand exceeds `CRASH_RUNS_MAX` concurrent runs.

## Likely incidents

- **Public RPC rate limits.** Runs slow down, then fail with `fork-failed`. Set `SOLANA_RPC_URL` to a dedicated endpoint.
- **Phoenix upgrades its program.** The program cache keys on the deployment slot, so the new binary loads automatically. If the global config layout changes, `Fork.open` fails with "global config has an unexpected layout". Check the offsets in `src/fork.ts` against the new program.
- **Phoenix API changes shape.** Parsing in `src/phoenix.ts` fails at the boundary. Update the wire types there.
- **A deposit is built wrong.** Every deposit is simulated on mainnet before the wallet sees it, and a failed simulation is shown instead of a sign button. To stop deposits entirely, remove the fix route and redeploy. No keys need revoking, because Sledline holds none.
