import { fileURLToPath } from "node:url";
import { PING_TEXT, PROTOCOL_VERSION, type ServerMessage, toBase64Url } from "@twocan/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_startWorker } from "wrangler";
import WebSocket from "ws";

/**
 * Runs the real Worker and Durable Objects in local workerd (no Cloudflare account needed)
 * and drives them with WebSocket clients, like browsers would.
 */

type Started = Awaited<ReturnType<typeof unstable_startWorker>>;
let worker: Started;
let base: URL;

beforeAll(async () => {
  worker = await unstable_startWorker({
    config: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)),
    // Real secrets in `.dev.vars` must not leak into the test, which has to behave the same on
    // every machine and in CI: blank the TURN secrets so the room gets STUN only.
    bindings: {
      TURN_KEY_ID: { type: "plain_text", value: "" },
      TURN_KEY_API_TOKEN: { type: "plain_text", value: "" },
    },
    dev: { server: { port: 0 }, inspector: false, persist: false, logLevel: "none" },
  });
  base = await worker.url;
}, 60_000);

afterAll(async () => {
  await worker?.dispose();
});

const browserToken = toBase64Url(new Uint8Array(16).fill(1));

async function client(query = "", origin = "http://localhost:5173") {
  const url = new URL(`/v1/ws${query}`, base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(url, { origin });
  const inbox: (ServerMessage | string)[] = [];
  const waiters: (() => void)[] = [];
  ws.on("message", (d) => {
    const text = d.toString();
    inbox.push(text === '{"t":"pong"}' ? text : JSON.parse(text));
    for (const w of waiters.splice(0)) w();
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
    ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
  const next = async () => {
    while (inbox.length === 0) await new Promise<void>((r) => waiters.push(r));
    return inbox.shift() as ServerMessage;
  };
  const send = (m: object) => ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...m }));
  return { ws, next, send, raw: (t: string) => ws.send(t) };
}

describe("hosted signal worker (local workerd)", () => {
  it("answers health checks", async () => {
    const res = await fetch(new URL("/healthz", base));
    expect(await res.json()).toMatchObject({ ok: true, runtime: "cloudflare" });
  });

  it("pairs by code, relays signals and refuses an intruder", async () => {
    const sender = await client();
    sender.send({ t: "create", browserToken });
    const created = await sender.next();
    if (created.t !== "created") throw new Error(JSON.stringify(created));
    expect(created.nameplate).toBeGreaterThan(0);
    // No TURN key in local dev, so the client is told why the relay is unavailable.
    expect(created.relay).toMatchObject({
      available: false,
      reason: "not-configured",
      poolUsedPct: 0,
    });

    const receiver = await client(`?code=${created.nameplate}`);
    receiver.send({ t: "join-code", nameplate: created.nameplate, browserToken });
    expect(await receiver.next()).toMatchObject({ t: "joined", roomId: created.roomId });
    expect(await sender.next()).toMatchObject({ t: "peer-joined" });

    sender.send({ t: "signal", payload: "SGk" });
    expect(await receiver.next()).toEqual({ t: "signal", payload: "SGk" });

    const intruder = await client(`?room=${created.roomId}`);
    intruder.send({ t: "join", roomId: created.roomId, browserToken });
    expect(await intruder.next()).toEqual({ t: "error", code: "E_ROOM_FULL" });
    expect(await sender.next()).toEqual({ t: "intruder" });

    sender.send({ t: "confirmed" });
    sender.send({ t: "close" });
    expect(await receiver.next()).toEqual({ t: "room-closed", reason: "cancelled" });
  });

  it("answers keepalives without waking the room", async () => {
    const sender = await client();
    sender.send({ t: "create", browserToken });
    await sender.next();
    sender.raw(PING_TEXT);
    expect(await sender.next()).toBe('{"t":"pong"}');
    sender.ws.close();
  });

  it("explains unknown codes and rooms over the socket", async () => {
    const byCode = await client("?code=99999");
    expect(await byCode.next()).toEqual({ t: "error", code: "E_ROOM_NOT_FOUND" });
    const roomId = toBase64Url(new Uint8Array(12).fill(9));
    const byRoom = await client(`?room=${roomId}`);
    byRoom.send({ t: "join", roomId, browserToken });
    expect(await byRoom.next()).toEqual({ t: "error", code: "E_ROOM_NOT_FOUND" });
  });

  it("lets a member back in when its network has used up its joins", async () => {
    const sender = await client();
    sender.send({ t: "create", browserToken });
    const created = await sender.next();
    if (created.t !== "created") throw new Error(JSON.stringify(created));
    let refused = false;
    for (let i = 0; i < 40 && !refused; i++) {
      const c = await client(`?room=${toBase64Url(new Uint8Array(12).fill(3))}`);
      c.send({ t: "join", roomId: toBase64Url(new Uint8Array(12).fill(3)), browserToken });
      const answer = await c.next();
      refused = answer.t === "error" && answer.code === "E_RATE_LIMITED";
    }
    expect(refused).toBe(true);
    const back = await client(`?rejoin=${created.roomId}`);
    back.send({ t: "rejoin", roomId: created.roomId, token: created.token });
    expect(await back.next()).toMatchObject({ t: "rejoined", roomId: created.roomId });
    // That address is for members only.
    const stranger = await client(`?rejoin=${created.roomId}`);
    stranger.send({ t: "join", roomId: created.roomId, browserToken });
    expect(await stranger.next()).toMatchObject({ t: "error" });
    const guesser = await client(`?rejoin=${created.roomId}`);
    guesser.send({ t: "rejoin", roomId: created.roomId, token: browserToken });
    expect(await guesser.next()).toMatchObject({ t: "error" });
  });

  it("refuses other origins", async () => {
    await expect(client("", "https://evil.example")).rejects.toThrow(/403/);
  });
});
