import { PROTOCOL_VERSION, type ServerMessage, toBase64Url } from "@twocan/protocol";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { loadConfig } from "./config.ts";
import { type RunningServer, startServer } from "./server.ts";

let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const browserToken = toBase64Url(new Uint8Array(16).fill(1));

/** A WebSocket client that queues incoming messages. */
async function client(port: number, query = "", origin = "https://twocan.test") {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/ws${query}`, { origin });
  const inbox: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  ws.on("message", (d) => {
    inbox.push(JSON.parse(d.toString()));
    for (const w of waiters.splice(0)) w();
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  const next = async (): Promise<ServerMessage> => {
    while (inbox.length === 0) await new Promise<void>((r) => waiters.push(r));
    return inbox.shift() as ServerMessage;
  };
  const send = (m: object) => ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ...m }));
  return { ws, next, send };
}

async function start(env: Record<string, string> = {}) {
  server = await startServer(
    loadConfig({ PORT: "0", HOST: "127.0.0.1", ALLOWED_ORIGINS: "https://twocan.test", ...env }),
  );
  return server.port;
}

describe("self-hosted signal server", () => {
  it("pairs two browsers over real WebSockets and relays signals", async () => {
    const port = await start();
    const sender = await client(port);
    sender.send({ t: "create", browserToken });
    const created = await sender.next();
    expect(created.t).toBe("created");
    if (created.t !== "created") return;

    const receiver = await client(port, `?code=${created.nameplate}`);
    receiver.send({ t: "join-code", nameplate: created.nameplate, browserToken });
    const joined = await receiver.next();
    expect(joined).toMatchObject({ t: "joined", roomId: created.roomId });
    expect(await sender.next()).toMatchObject({ t: "peer-joined" });

    receiver.send({ t: "signal", payload: "SGVsbG8" });
    expect(await sender.next()).toEqual({ t: "signal", payload: "SGVsbG8" });
    sender.ws.close();
    receiver.ws.close();
  });

  it("refuses WebSockets from other origins", async () => {
    const port = await start();
    await expect(client(port, "", "https://evil.example")).rejects.toThrow(/403/);
  });

  it("hands out coturn credentials when configured", async () => {
    const port = await start({
      TURN_SECRET: "0123456789abcdef0123",
      TURN_URLS:
        "turn:turn.twocan.test:3478?transport=udp,turns:turn.twocan.test:443?transport=tcp",
    });
    const sender = await client(port);
    sender.send({ t: "create", browserToken });
    const created = await sender.next();
    if (created.t !== "created") throw new Error("expected created");
    expect(created.ice[1]).toMatchObject({
      urls: expect.arrayContaining(["turn:turn.twocan.test:3478?transport=udp"]),
    });
    expect(created.ice[1]?.username).toMatch(/^\d+:[0-9a-f-]{36}$/);
    expect(created.relay).toMatchObject({
      available: true,
      reason: null,
      transferLimit: 5_000_000_000,
    });
    sender.ws.close();
  });

  it("serves health, readiness and opt-in metrics", async () => {
    const port = await start({ METRICS: "true" });
    expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/readyz`)).status).toBe(200);
    const metrics = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
    expect(metrics).toContain("twocan_rooms 0");
  });

  it("does not serve metrics unless enabled", async () => {
    const port = await start();
    expect((await fetch(`http://127.0.0.1:${port}/metrics`)).status).toBe(404);
  });
});

describe("config", () => {
  it("rejects bad values with a clear message", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow(/PORT/);
    expect(() => loadConfig({ TURN_SECRET: "0123456789abcdef0123" })).toThrow(/TURN_URLS/);
    expect(() => loadConfig({ CLOUDFLARE_TURN_KEY_ID: "abcdefgh12" })).toThrow(/both/);
  });

  it("parses lists and defaults", () => {
    const c = loadConfig({ ALLOWED_ORIGINS: "https://a.test, https://b.test" });
    expect(c.ALLOWED_ORIGINS).toEqual(["https://a.test", "https://b.test"]);
    expect(c.PORT).toBe(8788);
    expect(c.STUN_URLS).toEqual(["stun:stun.cloudflare.com:3478"]);
  });
});
