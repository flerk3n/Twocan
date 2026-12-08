/**
 * Load test for the self-hosted signal server (docs/PLAN.md M2).
 *
 *   pnpm --filter @twocan/signal load -- --rooms 5000 --pairs 1000
 *
 * Starts a server in-process (or targets `--url`), opens `rooms` waiting rooms, then pairs
 * `pairs` of them through a full join + signal round trip, and reports latency and memory.
 * Everything comes from one IP, so per-network limits are raised for the run.
 */
import { parseArgs } from "node:util";
import { PROTOCOL_VERSION, toBase64Url } from "@twocan/protocol";
import { DEFAULT_LIMITS } from "@twocan/signal-core";
import WebSocket from "ws";
import { loadConfig } from "../src/config.ts";
import { startServer } from "../src/server.ts";

const { values } = parseArgs({
  options: {
    rooms: { type: "string", default: "2000" },
    pairs: { type: "string", default: "500" },
    url: { type: "string" },
    concurrency: { type: "string", default: "200" },
  },
});
const ROOMS = Number(values.rooms);
const PAIRS = Math.min(Number(values.pairs), ROOMS);
const CONCURRENCY = Number(values.concurrency);
const token = () => toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

const server = values.url
  ? null
  : await startServer(loadConfig({ PORT: "0", HOST: "127.0.0.1" }), {
      // One machine plays every client, so per-network limits are lifted for the run.
      limits: {
        ...DEFAULT_LIMITS,
        creates: { capacity: 1e9, refillPerMs: 1e9 },
        joins: { capacity: 1e9, refillPerMs: 1e9 },
        socketsPerNetwork: 1e9,
      },
    });
const base = values.url ?? `ws://127.0.0.1:${server?.port}`;

type Client = { ws: WebSocket; next(): Promise<{ t: string; [k: string]: unknown }> };

function open(query = ""): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}/v1/ws${query}`);
    const inbox: { t: string }[] = [];
    const waiters: (() => void)[] = [];
    ws.on("message", (d) => {
      inbox.push(JSON.parse(d.toString()));
      for (const w of waiters.splice(0)) w();
    });
    ws.once("error", reject);
    ws.once("open", () =>
      resolve({
        ws,
        async next() {
          while (inbox.length === 0) await new Promise<void>((r) => waiters.push(r));
          return inbox.shift() as { t: string };
        },
      }),
    );
  });
}

const send = (c: Client, m: object) => c.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...m }));

async function pool<T>(n: number, fn: (i: number) => Promise<T>): Promise<T[]> {
  const out: T[] = new Array(n);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, n) }, async () => {
      while (next < n) {
        const i = next++;
        out[i] = await fn(i);
      }
    }),
  );
  return out;
}

const pct = (xs: number[], p: number) =>
  xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0;
const mem = () => Math.round(process.memoryUsage().rss / 1e6);

const rssBefore = mem();
let t0 = performance.now();
const senders = await pool(ROOMS, async () => {
  const c = await open();
  send(c, { t: "create", browserToken: token() });
  const msg = await c.next();
  if (msg.t !== "created") throw new Error(`create failed: ${JSON.stringify(msg)}`);
  return { c, roomId: msg.roomId as string };
});
const createSecs = (performance.now() - t0) / 1000;
console.log(
  `${ROOMS} waiting rooms in ${createSecs.toFixed(1)} s (${(ROOMS / createSecs).toFixed(0)}/s), RSS ${mem()} MB (+${mem() - rssBefore})`,
);

t0 = performance.now();
const latencies = await pool(PAIRS, async (i) => {
  const s = senders[i] as { c: Client; roomId: string };
  const start = performance.now();
  const r = await open(`?room=${s.roomId}`);
  send(r, { t: "join", roomId: s.roomId, browserToken: token() });
  if ((await r.next()).t !== "joined") throw new Error("join failed");
  if ((await s.c.next()).t !== "peer-joined") throw new Error("no peer-joined");
  send(s.c, { t: "signal", payload: "AAAA" });
  if ((await r.next()).t !== "signal") throw new Error("signal not relayed");
  const ms = performance.now() - start;
  r.ws.close();
  return ms;
});
const pairSecs = (performance.now() - t0) / 1000;
console.log(
  `${PAIRS} pairings in ${pairSecs.toFixed(1)} s (${((PAIRS / pairSecs) * 60).toFixed(0)}/min); ` +
    `join→signal p50 ${pct(latencies, 0.5).toFixed(1)} ms, p95 ${pct(latencies, 0.95).toFixed(1)} ms, p99 ${pct(latencies, 0.99).toFixed(1)} ms`,
);

for (const s of senders) s.c.ws.close();
await server?.close();
process.exit(0);
