# Twocan

Send files of any size straight from your browser to someone else's. End-to-end encrypted, never uploaded, no account, no install.

> **Status:** early development (milestone M0). Transfers do not work yet. See [`docs/PLAN.md`](docs/PLAN.md).

## How it works
1. Drop files on the page. You get a link, a QR code and a short code.
2. The other person opens the link and accepts.
3. Files stream directly between the two browsers over WebRTC and are written straight to their disk.

Keys are derived in the two browsers and never reach a server. If your networks block a direct connection, an encrypted relay carries the data (up to 5 GB per transfer). Details: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

Works in Chromium browsers (Chrome, Edge, Brave, Opera, Arc, Vivaldi) on desktop, and in Chrome on Android with limits.

## Develop
Requires Node.js 22.12+ and pnpm 10.

```sh
pnpm install
pnpm dev          # web on http://localhost:5173, signal on :8787
pnpm check        # lint, typecheck, unit tests
pnpm --filter @twocan/e2e install-browsers   # once
pnpm test:e2e
```

Read [`AGENTS.md`](AGENTS.md) for conventions and [`docs/`](docs) for the product spec, architecture and decisions.

## Self-hosting
Planned for v1.0: one Docker Compose file running the web app, the Node signal server and coturn.

## License
[MIT](LICENSE)
