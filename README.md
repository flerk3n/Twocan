# Twocan

Send files of any size straight from your browser to someone else's. End-to-end encrypted, never uploaded, no account, no install.

> **Status:** early development. Not launched and not security-audited yet. Staging: https://twocan-7fr.pages.dev

## How it works
1. Drop files on the page. You get a link, a QR code and a short code.
2. The other person opens the link and accepts.
3. Files stream directly between the two browsers over WebRTC and are written straight to their disk.

Keys are derived in the two browsers and never reach a server. If your networks block a direct connection, an encrypted relay carries the data (up to 5 GB per transfer).

Works in every current browser. Desktop Chrome and Edge save straight to disk with no size limit; Firefox, Safari and phones hold files in browser storage first, so free space there is the limit.

## Develop
Requires Node.js 22.12+ and pnpm 10.

```sh
pnpm install
pnpm dev          # web on http://localhost:5173, signal on :8787
pnpm check        # lint, typecheck, unit tests
pnpm --filter @twocan/e2e install-browsers   # once
pnpm test:e2e
```


## License
[MIT](LICENSE). The spoken-code word list is the EFF short wordlist #2 by the Electronic Frontier Foundation (CC BY 3.0 US); see `packages/crypto/src/wordlist.ts`.
