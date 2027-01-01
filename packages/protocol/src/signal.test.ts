import { describe, expect, it } from "vitest";
import { toBase64Url } from "./encoding.ts";
import {
  clientMessageSchema,
  PING_TEXT,
  PONG_TEXT,
  parseConnectIntent,
  serverMessageSchema,
} from "./signal.ts";

const id = (bytes: number) => toBase64Url(new Uint8Array(bytes).fill(1));
const roomId = id(12);
const token = id(16);

describe("client messages", () => {
  it("accepts every documented message", () => {
    const ok = [
      { t: "create", v: 1, browserToken: token },
      { t: "join", v: 1, roomId, browserToken: token },
      { t: "join-code", v: 1, nameplate: 7, browserToken: token },
      { t: "rejoin", v: 1, roomId, token },
      { t: "signal", v: 1, payload: "AAEC" },
      { t: "reject", v: 1, reason: "bad-key" },
      { t: "confirmed", v: 1 },
      { t: "refresh-ice", v: 1 },
      { t: "close", v: 1 },
      { t: "ping", v: 1 },
      {
        t: "report",
        v: 1,
        report: {
          outcome: "completed",
          role: "sender",
          connection: "direct",
          tier: "full",
          sizeBand: 2,
          speedBand: 3,
          durationBand: 1,
          filesBand: 0,
          relayedBand: 0,
          relayedUnits: 0,
        },
      },
    ];
    for (const m of ok)
      expect(clientMessageSchema.safeParse(m).success, JSON.stringify(m)).toBe(true);
  });

  it("rejects unknown types, extra fields and bad ids", () => {
    const bad = [
      { t: "nope", v: 1 },
      { t: "ping" },
      { t: "ping", v: 1, extra: true },
      { t: "join", v: 1, roomId: "short", browserToken: token },
      { t: "join-code", v: 1, nameplate: 0, browserToken: token },
      { t: "join-code", v: 1, nameplate: 1.5, browserToken: token },
      { t: "signal", v: 1, payload: "not base64url!" },
      { t: "signal", v: 1, payload: "A".repeat(49_153) },
      { t: "report", v: 1, report: { outcome: "completed", fileName: "secret.pdf" } },
    ];
    for (const m of bad)
      expect(clientMessageSchema.safeParse(m).success, JSON.stringify(m)).toBe(false);
  });
});

describe("server messages", () => {
  it("accepts created with Cloudflare-style ICE servers", () => {
    const msg = {
      t: "created",
      roomId,
      nameplate: 42,
      expiresAt: 1_800_000_000_000,
      token,
      relay: {
        available: true,
        reason: null,
        poolUsedPct: 12.5,
        allowanceLeft: 5e9,
        transferLimit: 5e9,
      },
      ice: [
        { urls: ["stun:stun.cloudflare.com:3478"] },
        {
          urls: [
            "turn:turn.cloudflare.com:3478?transport=udp",
            "turns:turn.cloudflare.com:443?transport=tcp",
          ],
          username: "u",
          credential: "c",
        },
      ],
    };
    expect(serverMessageSchema.safeParse(msg).success).toBe(true);
  });

  it("accepts rejoined", () => {
    expect(
      serverMessageSchema.safeParse({ t: "rejoined", roomId, sid: null, peerConnected: true })
        .success,
    ).toBe(true);
  });

  it("rejects ICE URLs with other schemes", () => {
    const relay = {
      available: false,
      reason: "pool",
      poolUsedPct: 100,
      allowanceLeft: 0,
      transferLimit: 5e9,
    };
    const msg = { t: "ice", ice: [{ urls: "https://evil.example" }], relay };
    expect(serverMessageSchema.safeParse(msg).success).toBe(false);
  });
});

describe("connect intents", () => {
  const url = (q: string) => new URL(`wss://signal.example/v1/ws${q}`);

  it("parses create, room and code", () => {
    expect(parseConnectIntent(url(""))).toEqual({ kind: "create" });
    expect(parseConnectIntent(url(`?room=${roomId}`))).toEqual({ kind: "room", roomId });
    expect(parseConnectIntent(url(`?rejoin=${roomId}`))).toEqual({ kind: "rejoin", roomId });
    expect(parseConnectIntent(url("?code=42"))).toEqual({ kind: "code", nameplate: 42 });
  });

  it("rejects anything else", () => {
    for (const q of [
      "?room=short",
      "?rejoin=short",
      "?code=0",
      "?code=042",
      "?code=100000",
      "?code=1&room=x",
      "?other=1",
    ]) {
      expect(parseConnectIntent(url(q)), q).toBeNull();
    }
    expect(parseConnectIntent(new URL("wss://signal.example/v2/ws"))).toBeNull();
  });
});

describe("keepalive strings", () => {
  it("are valid messages", () => {
    expect(clientMessageSchema.parse(JSON.parse(PING_TEXT))).toEqual({ t: "ping", v: 1 });
    expect(serverMessageSchema.parse(JSON.parse(PONG_TEXT))).toEqual({ t: "pong" });
  });
});
