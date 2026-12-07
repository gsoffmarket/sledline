# Security

## Reporting a vulnerability

Report privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue. Expect a reply within three days. Every confirmed report gets a fix and a regression test.

## Scope

In scope:

- The crash test and fix routes (`/api/v1/crash`, `/api/v1/fix`).
- The deposit transaction Sledline builds.
- The web page and wallet flow.

Out of scope:

- Phoenix's programs and API.
- The Solana RPC.
- Third-party wallets.

## Design

- Sledline holds no keys and never signs. The deposit is built unsigned with Phoenix's own SDK, simulated on mainnet, and signed and sent by the trader's wallet.
- The page refuses to sign with any wallet other than the one that was crash-tested.
- Inputs are parsed at the boundary: a Solana address, a bounded subaccount index, and an integer micro-USDC amount.
- Fork runs are expensive, so they are capped at two at once and one per client.
- Wallet addresses are never logged or stored. A list of accounts that a reopen would liquidate is a target list.
- CI runs secret scanning (gitleaks), a dependency audit and CodeQL. GitHub Actions are pinned to commit SHAs.
