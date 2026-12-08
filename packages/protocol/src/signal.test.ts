import { describe, expect, it } from "vitest";
import { toBase64Url } from "./encoding.ts";
import { clientMessageSchema, serverMessageSchema } from "./signal.ts";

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

  it("rejects ICE URLs with other schemes", () => {
    const msg = { t: "ice", ice: [{ urls: "https://evil.example" }] };
    expect(serverMessageSchema.safeParse(msg).success).toBe(false);
  });
});
