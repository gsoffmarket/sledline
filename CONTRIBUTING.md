# Contributing

```bash
pnpm install
pnpm dev                    # http://localhost:3000
pnpm test                   # pure reopen maths
pnpm crash <wallet>         # full crash test on a mainnet fork, report as JSON
```

- Keep each pull request to one change, around 100 lines where possible. Refactors go separately from features, and tests go with the code they cover.
- Commits use conventional prefixes (`feat`, `fix`, `refactor`, `test`, `docs`, `ci`, `chore`). The body explains why.
- `pnpm typecheck`, `pnpm test` and `pnpm build` must pass.
- Any number that comes from the fork is labelled as a fork result.
- Do not paste real wallet addresses in issues or pull requests.

The design and the reasons behind it are in [docs/architecture.md](docs/architecture.md).
