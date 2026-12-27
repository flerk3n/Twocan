# Contributing to Twocan

Thanks for helping. For anything bigger than a small fix, please open an issue first so nobody does work that can't be merged.

## Set up

```sh
pnpm install
pnpm dev                                     # website on :5173, signal server on :8787
pnpm --filter @twocan/e2e install-browsers   # once, for the browser tests
```

## Before you open a pull request

```sh
pnpm check       # lint, types and unit tests
pnpm test:e2e    # real transfers between browsers; run it if you touched the engine, signal server or transfer screens
```

If another project uses port 4173 or 8788, set `TWOCAN_E2E_WEB_PORT` and `TWOCAN_E2E_SIGNAL_PORT`.

## Ground rules

- Never log or report file names, file contents, codes, link secrets or full IP addresses.
- `packages/` never imports from `apps/`, and the engine, crypto and protocol packages stay free of browser APIs.
- Check every message that arrives from a peer or a server against its schema in `packages/protocol`.
- Text that people read lives in `apps/web/src/copy`.
- Changes to the cryptography need test vectors and a clear reason.
- A new dependency needs a reason too. The site loads nothing from third parties.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org), for example `fix(web): …`.

Security problems: please follow [SECURITY.md](SECURITY.md) and don't open a public issue.
