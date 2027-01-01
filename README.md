<div align="center">

<img src="apps/web/public/favicon.svg" width="72" alt="">

# Twocan

**Drop files. Share a link. They download straight from your browser to theirs.**

No upload, no account, no install. End-to-end encrypted.

### [usetwocan.pages.dev](https://usetwocan.pages.dev)

[![CI](https://github.com/flerk3n/Twocan/actions/workflows/ci.yml/badge.svg)](https://github.com/flerk3n/Twocan/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-ff7a1f.svg)](LICENSE)

<a href="https://usetwocan.pages.dev"><img src=".github/media/flight.webp" width="880" alt="A toucan takes a page from a branch, seals it in a locked box, flies over a server on a cloud and hands it to a second toucan."></a>

</div>

Most ways to send a big file make you upload it to someone else's computer first. The other person waits until that's done, then waits again to download it. Twocan connects your two browsers to each other, so the file goes across once and never sits on a server.

## Send something

1. Open [usetwocan.pages.dev](https://usetwocan.pages.dev) and drop your files on the page.
2. Send the link, let them scan the QR code, or read out the short code (like `7-otter-crisp-lamp`).
3. They look at what's on offer and accept. **Keep both tabs open** until it's done.

<img src=".github/media/screens.webp" alt="Three screens: sharing a link with a QR code and a spoken code, the receiver's offer with an Accept button, and a transfer in progress shown as a toucan flying between two people.">

## What you get

- **Nobody waits twice.** They receive while you send.
- **Private by design.** Files, file names and keys never reach our servers. Four emoji on both screens let you check that nobody is in the middle.
- **Every file is checked.** Each piece is authenticated and each whole file is hashed, so what lands is exactly what left.
- **Works through awkward networks.** If a direct connection is blocked, an encrypted relay passes the data along, over several connections at once to keep it quick.
- **No tracking.** No analytics, no cookies, no third-party requests.

## Good to know

| | |
| --- | --- |
| **Any size** in Chrome and Edge on a computer | They save straight to disk as the file arrives. |
| **Firefox, Safari and phones** | They hold files in the browser first, then save them, so free space there is the limit. |
| **5 GB** when relayed | Some company networks, VPNs and mobile carriers block direct connections. The screen tells you when that happens. |
| **One link, one person** | A link works for a single receiver and expires after 30 minutes if nobody opens it. |
| **Short drops are fine** | If you change networks or lose the connection, it reconnects and continues where it stopped, for up to two minutes. Closing or reloading a tab ends the transfer. |
| **Folders** keep their structure | Chrome and Edge on a computer save them as folders. Other browsers give you a ZIP. Empty folders are left out. |
| **Send more** | While you both keep the page open, you can send the same person more files without a new link. |

## Is it safe?

The two browsers agree on keys using a password-authenticated key exchange ([CPace](https://datatracker.ietf.org/doc/draft-irtf-cfrg-cpace/)), where the password is the secret in your link or the words in your code. Everything after that is encrypted with AES-256-GCM, on top of the encryption WebRTC already has.

| Who | Can see | Can't see |
| --- | --- | --- |
| The signal server, which introduces the browsers | That a link was opened and when, IP addresses, the rough size of a transfer | Files, file names, keys, the secret in your link |
| The relay, only when needed | IP addresses, how much data passes | What the data is |
| The person you're sending to | What you offer them, and your IP address | Anything else |

Two honest caveats:

- **Twocan has not had an independent security audit.** The cryptography is built from well-reviewed libraries and tested against published vectors, but nobody outside the project has reviewed it yet.
- As with any web app, you trust the site to serve you the real code. If that matters to you, run your own copy.

Found a hole? Please [report it privately](SECURITY.md).

## Run it yourself

You need Node.js 22.12 or newer and [pnpm](https://pnpm.io) 10.

```sh
git clone https://github.com/flerk3n/Twocan.git
cd Twocan
pnpm install
pnpm dev
```

Open http://localhost:5173 in two windows and send yourself a file. No accounts or keys are needed.

<details>
<summary><b>Host your own copy</b></summary>

There are two parts: a static website, and a small signal server that introduces browsers to each other.

**Signal server, with Docker**

```sh
docker build -f infra/signal/Dockerfile -t twocan-signal .
docker run -p 8788:8788 -e ALLOWED_ORIGINS=https://files.example.com twocan-signal
```

Put it behind HTTPS (browsers need `wss://`). If that's a reverse proxy, also set `TRUST_PROXY=true`.

| Variable | What it does |
| --- | --- |
| `ALLOWED_ORIGINS` | Your website's address. Empty allows any site, so always set it in public. |
| `TURN_URLS`, `TURN_SECRET` | Your own [coturn](https://github.com/coturn/coturn) relay. |
| `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_API_TOKEN` | Or Cloudflare's relay instead. Read the note on cost below. |

Without a relay, transfers work whenever a direct connection is possible.

**Cost:** Cloudflare's relay is free up to 1,000 GB a month, then billed, with no spending cap. This Node server only counts what browsers report. The Cloudflare version below can measure real usage and shut the relay off in time.

**Website**

```sh
VITE_SIGNAL_URL=wss://signal.example.com pnpm --filter @twocan/web build
```

Upload `apps/web/dist` to any static host that serves `index.html` for unknown paths. The generated `_headers` file holds the security headers, in the format Cloudflare Pages reads; on other hosts, copy them over.

**All on Cloudflare**

The hosted version runs on Pages, Workers and Durable Objects. `pnpm deploy:signal` and `pnpm deploy:web` publish both, and `apps/signal-worker/wrangler.jsonc` lists the secrets it can use. Set `ACCOUNT_ID` and `ANALYTICS_API_TOKEN` (a token with only *Account Analytics: Read*) and it checks the relay's real usage every 30 seconds, cuts off any room that goes far past the limit, and closes the relay before the free tier runs out. This is a strong safeguard, not a guarantee: Cloudflare's numbers arrive a few minutes late.

</details>

## How it's built

TypeScript throughout, in a pnpm and Turborepo monorepo.

| Where | What |
| --- | --- |
| `apps/web` | The site: React, Vite, Tailwind, and three.js for the toucan |
| `packages/engine` | The transfer itself: chunking, flow control, several connections at once |
| `packages/crypto` | Key exchange, encryption, codes and links |
| `packages/protocol` | Message formats shared by both ends |
| `packages/signal-core` | Rooms, limits and relay access |
| `apps/signal-worker`, `apps/signal` | The signal server on Cloudflare, and on Node.js |
| `e2e` | Real transfers between Chromium, Firefox and WebKit |

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the short version of how to get set up. If a transfer was slow or failed, open **Connection details** on the transfer screen and paste the report: it has no file names, codes or IP addresses in it.

## License

[MIT](LICENSE). The words in spoken codes come from the [EFF short wordlist #2](https://www.eff.org/dice) by the Electronic Frontier Foundation, CC BY 3.0 US.
