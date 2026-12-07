# Architecture

## Bird's-eye view

Phoenix stock and commodity perps trade all weekend, but their outside price stops on Friday at 8pm New York time. Phoenix then prices them from its own book until Sunday at 8pm, when the price snaps to the real market, for every stock in a cross-margined account at once.

Sledline answers one question for one wallet: what does Phoenix's program do to this account at that reopen, and what is the smallest fix that survives it? It answers by running Phoenix itself, not a model of it:

1. Read the wallet's subaccounts and positions from Phoenix's API.
2. Measure every recorded reopen for the markets held, from Phoenix's market-hours calendars and hourly mark candles.
3. Copy Phoenix's programs and every account the test touches from mainnet into LiteSVM, a local Solana runtime.
4. Force each scenario's reopen prices through the fork's oracle feeds, then send the same permissionless liquidation keepers send on mainnet. Phoenix's program decides what is liquidated.
5. Size a USDC deposit from the deficit Phoenix reports, rerun every scenario with it, and keep it only if every rerun survives.
6. Build that deposit as a real mainnet transaction for the trader's own wallet to sign.

Every number from steps 3 to 5 is a fork result and is labelled as one.

## Codemap

```
src/
  solana.ts      Mainnet RPC adapter: batched reads, backoff, on-disk program cache
  phoenix.ts     Phoenix HTTP adapter: markets, trader state, marks, candles, calendars
  reopen.ts      Pure core: closures from calendars, measured reopen moves, scenarios
  fork.ts        LiteSVM fork: seeding, forced reopen, Hawkeye margin views, liquidation
  crash.ts       The crash test: wallet to scenarios to fork runs to verified fix
  deposit.ts     Builds and simulates the mainnet deposit with Phoenix's Rise SDK
  app/           Next.js page and the /api/v1 routes (crash streams NDJSON, fix builds a tx)
scripts/crash.ts Command-line crash test that prints the report as JSON
```

`reopen.ts` is pure and has no imports beyond types. `fork.ts` and `deposit.ts` are the only modules that speak Solana instructions. `crash.ts` composes them and owns no I/O of its own beyond calling the adapters.

## How a reopen is forced on the fork

Each step exists because Phoenix refused without it:

- **Programs** load through the upgradeable loader from mainnet programdata. The clock is set first, or LiteSVM treats them as not yet deployed.
- **Restart interlock.** Global config records the cluster's last restart slot, and Phoenix refuses to act unless the fork's `LastRestartSlot` sysvar matches.
- **Oracles.** Each market prices from the median of five feeds. All five feed keys are swapped for keys the fork holds, in their permission accounts and in the perp asset map.
- **Price walk.** Phoenix rejects a feed more than 5% from the others, so prices walk to the target in steps of at most 4%. Every active market is republished on every step, because liquidation checks the marks of every market in the trader's and the counterparty maker's position maps, including zero-size entries.
- **Makers.** Every spline maker requotes at the new price, as at a real reopen. Makers left at Friday's price make liquidation walk stale curves until it runs out of compute.
- **Liquidation** is `LiquidateViaMarketOrder` with the exact 65-byte layout mainnet keepers send. Every fork transaction requests the 1.4M compute-unit maximum.

## Invariants

- Nothing in Sledline signs or sends a mainnet transaction. The fix is built unsigned and the trader's wallet signs it.
- A fix is shown only after every scenario rerun on the fork with it survives.
- Fork results are always labelled as fork results.
- The scenario core (`reopen.ts`) never does I/O.
- Wallet addresses are never logged.

## Key decisions

| Decision | Chosen | Rejected, and why |
| --- | --- | --- |
| Fork engine | LiteSVM seeded from mainnet in-process | Surfpool: version 1.0.0 cannot load Phoenix's SBPF v3 program. |
| Liquidation verdict | Phoenix's own program on the fork | A margin formula: it would be a model of Phoenix, and the brief asks for Phoenix's answer. |
| Margin reads | Hawkeye, Phoenix's read-only view program, on the fork | Re-implementing margin maths client-side. |
| Fix | Smallest verified USDC deposit | Size-down orders: they need order placement through the trader's position authority on the fork. That is planned but not built. |
| Delivery | One Next.js app, progress streamed as NDJSON over one GET | A job queue and worker: a run takes about 45 seconds, and a stream keeps it to one deployable unit. |
| Hosting | Page and API on Vercel; a capped VPS container kept as a fallback, reachable through a `beforeFiles` rewrite | The VPS as primary: it is shared, has about 1 GB free, so runs queue one at a time, and every deploy is a slow image upload. Calling the VPS from the browser: it needs CORS and a second origin. |
| Wallet | Wallet Standard (`@wallet-standard/app`) | The wallet-adapter stack: several packages and React providers to reach the same two features. |

## Defaults applied

- **No database.** Nothing about a wallet is stored. Reopen history is cached in memory for six hours per server.
- **Time.** Computed in UTC. Calendar times are New York local, resolved per date for daylight saving. The API sends RFC 3339 with `Z`.
- **Money.** Amounts that move (the deposit) cross the API as integer micro-USDC. Margin figures are display-only USD read from Hawkeye.
- **API.** Under `/v1`. Errors are RFC 9457 problem documents with a stable `code`.
- **Idempotency.** `POST /api/v1/fix` creates nothing server-side: it builds and simulates an unsigned transaction. The trader's wallet sends it once, and the blockhash expiry bounds replays.
- **Rate limits.** At most `CRASH_RUNS_MAX` crash tests at once (two by default, one in the VPS fallback) and one per client. Beyond that the API returns 429 with `Retry-After`.
- **Input.** The wallet is parsed as a Solana address at the boundary. The subaccount and amount are bounded integers.
- **Config.** `SOLANA_RPC_URL` (default: the public mainnet RPC) is validated when the server loads.
- **Logging.** Structured JSON to stdout with request IDs, and no wallet addresses.
- **UI.** WCAG 2.2 AA, measured in `docs/design.md`. Copy lives in `src/app/en.json`.

## Not planned

- Ledgers, reminders, receipts or any stored history of tested wallets.
- Running on mainnet or sending anything without the trader's signature.
- Predicting Sunday's price. Scenarios are recorded reopens and stresses, not forecasts.
