<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/logo.svg">
  <img src="public/brand/logo-on-light.svg" alt="Sledline" height="32">
</picture>

# Sledline

**A crash test for Phoenix perp accounts on Solana: see whether the Sunday stock reopen gets your account liquidated, then sign the fix that survives it.**

[![CI](https://github.com/gsoffmarket/sledline/actions/workflows/ci.yml/badge.svg)](https://github.com/gsoffmarket/sledline/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6.svg)
![Node](https://img.shields.io/badge/node-%3E%3D22-339933.svg)

**Live:** [sledline-ashen.vercel.app](https://sledline-ashen.vercel.app)

Paste a Phoenix wallet. Sledline does the following:
- Copies the account onto a mainnet fork.
- Forces the weekend reopen at the worst price moves recorded for the markets you hold.
- Lets Phoenix's own program decide what it liquidates.
- Finds the smallest USDC deposit that survives every scenario, and proves it on the fork.
- Builds that deposit as a real transaction for your own wallet to sign.

Every number from the fork is labelled as a fork result.

## What it is

- **Crash test.** A LiteSVM fork seeded from Solana mainnet, running Phoenix's real programs against a copy of your account.
- **Reopen history.** Every recorded weekend and holiday reopen for the markets you hold, measured from Phoenix's market-hours calendars and mark candles.
- **Verified fix.** The smallest deposit that keeps the account off the liquidation path, accepted only after a rerun on the fork survives.
- **Wallet signing.** The deposit is built with Phoenix's Rise SDK, simulated on mainnet, and signed in any Wallet Standard wallet.

## The problem it solves

1. Phoenix stock and commodity perps trade all weekend, but their outside price stops at Friday 8pm New York time. At Sunday 8pm the price snaps to the real market.
2. Cross margin moves every stock in the account at the same moment, so one bad open hits all positions at once.
3. Liquidation-distance numbers describe today's price. They say nothing about the next reopen.
4. Nobody can test what Phoenix will actually do to their account without risking the account.

Sledline runs the reopen on a copy of the account, with Phoenix's own program as the judge, before Friday's close.

## How it works

```mermaid
flowchart LR
  W[Wallet] --> A[Phoenix API: positions, marks]
  A --> H[Reopen history: calendars + candles]
  H --> S[Scenarios: worst recorded, band edge + worst snap]
  A --> F[LiteSVM fork seeded from mainnet]
  S --> F
  F --> L[Phoenix liquidates, or not]
  L --> X[Smallest deposit, rerun on fork]
  X --> T[Unsigned deposit tx, simulated on mainnet]
  T --> U[Trader signs in own wallet]
```

1. Read the wallet's subaccounts, positions and spot collateral from Phoenix's API.
2. Measure every recorded reopen for each market held. A reopen move runs from the last close before the closure to the high and low of the first hour after it.
3. Build two scenarios:
   - **Worst recorded reopen:** the past reopen that would have cost this account the most, with every market moving at once.
   - **Band-edge stress:** each market first drifts to its closed-market band edge (1/maxLeverage), then snaps by its worst recorded move.
4. Seed a fork:
   - Load Phoenix's programs and global state, the trader accounts, and every order book involved.
   - Take over the oracle feeds and walk prices to the reopen level in steps Phoenix accepts.
   - Have the makers requote.
5. Send the permissionless `LiquidateViaMarketOrder` keepers use on mainnet. Phoenix decides each liquidation.
6. Size a deposit from the deficit Phoenix reports, rerun every scenario with it, and keep it only if all of them survive.
7. Bisect the uniform gap at which Phoenix starts liquidating: the account's breaking gap.

## Key features

| Area | Capability |
| --- | --- |
| Verdict | Survives, liquidated or underwater, as decided by Phoenix's program on a fork |
| Scenarios | Worst recorded reopen (joint) and band edge plus worst snap, from up to a year of Phoenix mark history |
| Breaking gap | The uniform reopen gap at which Phoenix starts liquidating, played out on the fork |
| Fix | Smallest USDC deposit per subaccount, verified by rerunning every scenario |
| Signing | Unsigned deposit built with Phoenix's Rise SDK, simulated on mainnet, signed by the trader |
| Coverage | Cross and isolated subaccounts, spot collateral, US equities and CME commodity calendars with DST and holidays |
| Public RPC | Batched reads, backoff with jitter, program binaries cached by deployment slot |

## Verified results

These are fork results from a live 8x cross-margin account with 14 positions, $181k of it in markets that close for the weekend. All were measured on 7 Dec 2026 with `pnpm crash <wallet>`:

| Reopen | What Phoenix did on the fork |
| --- | --- |
| Worst recorded (29 Nov 2026) | Survives: effective collateral $38.2k to $33.8k |
| Band edge plus worst snap | Survives: $15.9k against $7.7k maintenance |
| Uniform 18% to 19% gap (breaking gap) | Liquidates part of one position, 14 to 13 positions |
| Uniform 22% gap | Liquidates 13 of 14 positions |
| Uniform 30% gap | Underwater: Phoenix refuses market liquidation and the backstop takes the account |

For the 22% gap, Sledline's fix was a deposit of $8,060 USDC. With it, every scenario rerun on the fork survived. A full crash test takes about 47 seconds on the public RPC, of which about 7 seconds is CPU.

## How it is built

- Phoenix decides every liquidation, and Hawkeye, Phoenix's read-only view program, reports every margin figure. Sledline does not re-implement Phoenix's risk maths.
- The pure scenario core (`src/reopen.ts`) is unit-tested. Thin adapters cover Solana RPC, the Phoenix API, the fork and deposits.
- Nothing is stored and nothing is signed server-side.
- One deployable Next.js app streams progress as NDJSON.

| Milestone | State |
| --- | --- |
| Fork crash test with Phoenix's own liquidations | Built |
| Recorded-reopen and band-edge scenarios | Built |
| Verified deposit fix, signed in the trader's wallet | Built |
| Breaking gap | Built |
| Size-down fix (reduce-only orders verified on the fork) | Next |
| Stop-loss check against the closed-market band | Planned |

## Quick start

Prerequisites: Node 22+ and pnpm 10.

```bash
git clone https://github.com/gsoffmarket/sledline.git
cd sledline
pnpm install
pnpm dev
```

Open http://localhost:3000 and paste a Phoenix wallet that holds stock or commodity perps, or use the live app at https://sledline-ashen.vercel.app.

## Reproduce the results

1. Run the unit tests for calendars, reopen moves and scenarios. All tests should pass.

   ```bash
   pnpm test
   ```

2. Run a full crash test from the command line. It prints timed stages to stderr and the report as JSON to stdout: scenarios, each run's verdict, the breaking gap and the fix.

   ```bash
   pnpm crash <wallet> > report.json
   ```

3. Check that it builds for production.

   ```bash
   pnpm typecheck
   pnpm build
   ```

## Run it anywhere

| Environment | How |
| --- | --- |
| Laptop | `pnpm dev`, or `pnpm build && pnpm start` |
| Server or VPS | The Docker image (`Dockerfile`, `deploy/compose.yml`), or Node 22+ with `pnpm build && pnpm start`. About 600 MB of memory per concurrent test. This is how the live API runs |
| Vercel | Import the repo. Alone, the API routes run as 300-second Node functions. With `SLEDLINE_API_ORIGIN` set, Vercel serves the page and proxies the API to your server. This is how the live page runs |
| Cloud functions | Any Node runtime that loads native addons and allows 300-second requests |

Set `SOLANA_RPC_URL` to use a dedicated RPC instead of the public endpoint. See [docs/operations.md](docs/operations.md).

## API reference

| Route | Purpose |
| --- | --- |
| `GET /api/v1/crash?wallet=` | Runs the crash test. Streams NDJSON: `stage` lines, then one `report` or `error` line |
| `POST /api/v1/fix` | Body `{ wallet, subaccount, amountMicroUsdc }`. Returns an unsigned deposit transaction and its mainnet simulation |
| `pnpm crash <wallet>` | The crash test from the command line, as JSON |

## Project structure

```
src/
  reopen.ts        pure core: closures, reopen moves, scenarios (tested)
  fork.ts          LiteSVM mainnet fork: forced reopen, Hawkeye views, liquidation
  crash.ts         wallet to scenarios to fork runs to verified fix
  deposit.ts       mainnet deposit built with Phoenix's Rise SDK
  phoenix.ts       Phoenix HTTP adapter
  solana.ts        Solana RPC adapter for the public endpoint
  app/             Next.js page, wallet signing, /api/v1 routes
scripts/crash.ts   command-line crash test
docs/              architecture, design tokens, operations
```

## Documentation

- [docs/architecture.md](docs/architecture.md): the fork recipe, invariants, decisions and the defaults applied.
- [docs/design.md](docs/design.md): design tokens and measured contrast.
- [docs/operations.md](docs/operations.md): running, logs and likely incidents.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md) and [CHANGELOG.md](CHANGELOG.md).

Fork results show what Phoenix's program does at a forced price. They are not a prediction of Sunday's price, and none of this is financial advice.

## License

[MIT](LICENSE)
