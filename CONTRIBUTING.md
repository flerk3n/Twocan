# Contributing

Thanks for helping. Start with [`AGENTS.md`](AGENTS.md): it lists the stack, commands and conventions, and applies to people as much as to AI agents.

- Open an issue before large changes, so we can agree on the approach.
- Check [`docs/DECISIONS.md`](docs/DECISIONS.md) before proposing a different library or design. If you want to change a decision, say which entry and why.
- Keep PRs small. Run `pnpm check` and, for transfer-related changes, `pnpm test:e2e`.
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` …).
- Changes to `packages/crypto` need test vectors and a second reviewer.
- Never add analytics, trackers or third-party requests to the web client.

Security issues: see [`SECURITY.md`](SECURITY.md). Please do not open public issues for them.
