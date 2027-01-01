import { RESUME_WINDOW_MS } from "@twocan/protocol";
import { describe, expect, it } from "vitest";
import { DEFAULT_TIMINGS } from "./room.ts";
import { type FakeClient, testHub, token } from "./test-support.ts";

async function created(env: ReturnType<typeof testHub>) {
  const sender = env.connect();
  await sender.send({ t: "create", browserToken: token(1) });
  const msg = sender.last();
  if (msg?.t !== "created") throw new Error(`expected created, got ${JSON.stringify(msg)}`);
  return { sender, roomId: msg.roomId, nameplate: msg.nameplate, senderToken: msg.token };
}

async function joined(env: ReturnType<typeof testHub>) {
  const room = await created(env);
  const receiver = env.connect(`?room=${room.roomId}`, "198.51.100.9");
  await receiver.send({ t: "join", roomId: room.roomId, browserToken: token(2) });
  const msg = receiver.last();
  if (msg?.t !== "joined") throw new Error(`expected joined, got ${JSON.stringify(msg)}`);
  return { ...room, receiver, receiverToken: msg.token, sid: msg.sid };
}

const lastError = (c: FakeClient) => {
  const m = c.last();
  return m?.t === "error" ? m.code : m?.t;
};

describe("rooms", () => {
  it("creates a room with nameplate, token and ICE servers", async () => {
    const env = testHub();
    const { sender, nameplate } = await created(env);
    const msg = sender.last();
    expect(msg).toMatchObject({
      t: "created",
      nameplate: 1,
      ice: [{ urls: ["stun:stun.cloudflare.com:3478"] }],
    });
    expect(nameplate).toBe(1);
    expect(env.count("room.created")).toBe(1);
  });

  it("pairs a receiver by link and gives both the same sid", async () => {
    const env = testHub();
    const { sender, sid } = await joined(env);
    expect(sender.last()).toEqual({ t: "peer-joined", sid });
    expect(env.count("room.joined.link")).toBe(1);
  });

  it("pairs a receiver by code", async () => {
    const env = testHub();
    const { sender, nameplate } = await created(env);
    const receiver = env.connect(`?code=${nameplate}`);
    await receiver.send({ t: "join-code", nameplate, browserToken: token(2) });
    expect(receiver.last()?.t).toBe("joined");
    expect(sender.last()?.t).toBe("peer-joined");
  });

  it("forwards signal payloads both ways, opaquely", async () => {
    const env = testHub();
    const { sender, receiver } = await joined(env);
    await sender.send({ t: "signal", payload: "AAAA" });
    await receiver.send({ t: "signal", payload: "BBBB" });
    expect(receiver.last()).toEqual({ t: "signal", payload: "AAAA" });
    expect(sender.last()).toEqual({ t: "signal", payload: "BBBB" });
  });

  it("refuses a second receiver and tells the sender", async () => {
    const env = testHub();
    const { sender, roomId } = await joined(env);
    const intruder = env.connect(`?room=${roomId}`);
    await intruder.send({ t: "join", roomId, browserToken: token(3) });
    expect(lastError(intruder)).toBe("E_ROOM_FULL");
    expect(intruder.closed).not.toBeNull();
    expect(sender.last()).toEqual({ t: "intruder" });
  });

  it("drops a receiver with a wrong code and lets the right one join", async () => {
    const env = testHub();
    const { sender, receiver, roomId } = await joined(env);
    await sender.send({ t: "reject", reason: "bad-key" });
    expect(lastError(receiver)).toBe("E_BAD_CODE");
    expect(receiver.closed).not.toBeNull();
    const second = env.connect(`?room=${roomId}`);
    await second.send({ t: "join", roomId, browserToken: token(4) });
    expect(second.last()?.t).toBe("joined");
  });

  it("closes the room after three wrong codes", async () => {
    const env = testHub();
    const { sender, roomId } = await created(env);
    for (let i = 0; i < 3; i++) {
      const r = env.connect(`?room=${roomId}`);
      await r.send({ t: "join", roomId, browserToken: token(5) });
      await sender.send({ t: "reject", reason: "bad-key" });
    }
    expect(sender.of("room-closed")).toEqual([{ t: "room-closed", reason: "too-many-failures" }]);
    const late = env.connect(`?room=${roomId}`);
    await late.send({ t: "join", roomId, browserToken: token(6) });
    expect(lastError(late)).toBe("E_ROOM_NOT_FOUND");
    expect(env.hub.roomCount).toBe(0);
  });

  it("releases the nameplate once confirmed, and stops accepting joins", async () => {
    const env = testHub();
    const { sender, roomId, nameplate } = await joined(env);
    await sender.send({ t: "confirmed" });
    const byCode = env.connect(`?code=${nameplate}`);
    await byCode.send({ t: "join-code", nameplate, browserToken: token(7) });
    expect(lastError(byCode)).toBe("E_ROOM_NOT_FOUND");
    const byLink = env.connect(`?room=${roomId}`);
    await byLink.send({ t: "join", roomId, browserToken: token(7) });
    expect(lastError(byLink)).toBe("E_ROOM_FULL");
    // The freed nameplate goes to the next room.
    const next = await created(env);
    expect(next.nameplate).toBe(nameplate);
  });

  it("only lets the sender reject or confirm", async () => {
    const env = testHub();
    const { receiver } = await joined(env);
    await receiver.send({ t: "confirmed" });
    expect(lastError(receiver)).toBe("E_INTERNAL");
  });

  it("closes the room on request", async () => {
    const env = testHub();
    const { sender, receiver } = await joined(env);
    await sender.send({ t: "close" });
    expect(receiver.of("room-closed")).toEqual([{ t: "room-closed", reason: "cancelled" }]);
    expect(sender.closed).not.toBeNull();
    expect(env.hub.roomCount).toBe(0);
  });

  it("refreshes ICE credentials", async () => {
    const env = testHub();
    const { receiver } = await joined(env);
    await receiver.send({ t: "refresh-ice" });
    expect(receiver.last()?.t).toBe("ice");
  });

  it("answers pings and counts reports without storing them", async () => {
    const env = testHub();
    const { sender } = await created(env);
    await sender.send({ t: "ping" });
    expect(sender.last()).toEqual({ t: "pong" });
    await sender.send({
      t: "report",
      report: {
        outcome: "completed",
        role: "sender",
        connection: "direct",
        tier: "full",
        sizeBand: 1,
        speedBand: 1,
        durationBand: 1,
        filesBand: 0,
        relayedBand: 0,
        relayedUnits: 0,
      },
    });
    expect(env.count("report")).toBe(1);
  });
});

describe("reconnects and expiry", () => {
  it("holds a slot during the grace period and replays missed signals", async () => {
    const env = testHub();
    const { sender, receiver, roomId, receiverToken } = await joined(env);
    await sender.send({ t: "confirmed" });
    receiver.disconnect();
    expect(sender.last()).toEqual({ t: "peer-left" });
    await sender.send({ t: "signal", payload: "MISSED" });
    env.scheduler.advance(30_000);
    const back = env.connect(`?rejoin=${roomId}`);
    await back.send({ t: "rejoin", roomId, token: receiverToken });
    expect(back.inbox).toEqual([
      { t: "rejoined", roomId, sid: expect.any(String), peerConnected: true },
      { t: "signal", payload: "MISSED" },
    ]);
    expect(sender.last()).toEqual({ t: "peer-back" });
  });

  it("keeps a confirmed room open for as long as clients try to resume", async () => {
    const env = testHub();
    const { sender, receiver, roomId, receiverToken } = await joined(env);
    await sender.send({ t: "confirmed" });
    receiver.disconnect();
    env.scheduler.advance(DEFAULT_TIMINGS.graceMs + 1_000);
    env.scheduler.advance(RESUME_WINDOW_MS - DEFAULT_TIMINGS.graceMs - 1_000);
    const back = env.connect(`?room=${roomId}`);
    await back.send({ t: "rejoin", roomId, token: receiverToken });
    expect(back.inbox[0]).toMatchObject({ t: "rejoined", peerConnected: true });
    back.disconnect();
    env.scheduler.advance(DEFAULT_TIMINGS.resumeGraceMs + 1);
    expect(sender.last()).toEqual({ t: "room-closed", reason: "receiver-gone" });
  });

  it("tells a returning sender the session id it missed", async () => {
    const env = testHub();
    const { sender, roomId, senderToken } = await created(env);
    sender.disconnect();
    const receiver = env.connect(`?room=${roomId}`);
    await receiver.send({ t: "join", roomId, browserToken: token(2) });
    const joinedMsg = receiver.last();
    const back = env.connect(`?room=${roomId}`);
    await back.send({ t: "rejoin", roomId, token: senderToken });
    expect(back.inbox[0]).toEqual({
      t: "rejoined",
      roomId,
      sid: joinedMsg?.t === "joined" ? joinedMsg.sid : "missing",
      peerConnected: true,
    });
  });

  it("frees the receiver slot when ICE credentials fail during join", async () => {
    let fail = false;
    const env = testHub({
      ice: {
        issue: async () => {
          if (fail) throw new Error("down");
          return [{ urls: ["stun:stun.cloudflare.com:3478"] }];
        },
      },
    });
    const { roomId } = await created(env);
    fail = true;
    const first = env.connect(`?room=${roomId}`);
    await first.send({ t: "join", roomId, browserToken: token(2) });
    expect(lastError(first)).toBe("E_SIGNAL_UNREACHABLE");
    fail = false;
    const retry = env.connect(`?room=${roomId}`);
    await retry.send({ t: "join", roomId, browserToken: token(2) });
    expect(retry.last()?.t).toBe("joined");
  });

  it("refuses rejoin with a wrong token", async () => {
    const env = testHub();
    const { sender, receiver, roomId } = await joined(env);
    await sender.send({ t: "confirmed" });
    receiver.disconnect();
    const thief = env.connect(`?room=${roomId}`);
    await thief.send({ t: "rejoin", roomId, token: token(9) });
    expect(lastError(thief)).toBe("E_ROOM_NOT_FOUND");
  });

  it("closes the room when the sender does not come back", async () => {
    const env = testHub();
    const { sender, receiver } = await joined(env);
    sender.disconnect();
    env.scheduler.advance(60_001);
    expect(receiver.of("room-closed")).toEqual([{ t: "room-closed", reason: "sender-gone" }]);
    expect(env.hub.roomCount).toBe(0);
  });

  it("frees an unconfirmed receiver's slot as soon as it disconnects", async () => {
    const env = testHub();
    const { sender, receiver, roomId } = await joined(env);
    receiver.disconnect();
    expect(sender.last()).toEqual({ t: "peer-left" });
    const next = env.connect(`?room=${roomId}`);
    await next.send({ t: "join", roomId, browserToken: token(3) });
    expect(next.last()?.t).toBe("joined");
  });

  it("expires a room nobody joined after 30 minutes", async () => {
    const env = testHub();
    const { sender } = await created(env);
    env.scheduler.advance(30 * 60_000);
    expect(sender.of("room-closed")).toEqual([{ t: "room-closed", reason: "expired" }]);
    expect(env.hub.roomCount).toBe(0);
  });

  it("keeps a confirmed room past the waiting TTL", async () => {
    const env = testHub();
    const { sender, receiver } = await joined(env);
    await sender.send({ t: "confirmed" });
    env.scheduler.advance(31 * 60_000);
    await sender.send({ t: "signal", payload: "STILL" });
    expect(receiver.last()).toEqual({ t: "signal", payload: "STILL" });
  });
});

describe("input validation and abuse limits", () => {
  it("refuses unknown paths and malformed messages", async () => {
    const env = testHub();
    const bad = env.connect("?nope=1");
    expect(bad.closed).not.toBeNull();
    const c = env.connect();
    await c.raw("{not json");
    expect(lastError(c)).toBe("E_INTERNAL");
    expect(c.closed).not.toBeNull();
  });

  it("refuses messages that do not match the connect intent", async () => {
    const env = testHub();
    const { roomId } = await created(env);
    const c = env.connect(`?room=${roomId}`);
    await c.send({ t: "create", browserToken: token() });
    expect(lastError(c)).toBe("E_INTERNAL");
  });

  it("refuses unsupported protocol versions", async () => {
    const env = testHub();
    const c = env.connect();
    await c.send({ t: "create", browserToken: token(), v: 99 });
    expect(lastError(c)).toBe("E_PROTOCOL_VERSION");
  });

  it("limits room creation per network", async () => {
    const env = testHub();
    let limited = 0;
    for (let i = 0; i < 31; i++) {
      const c = env.connect("", "192.0.2.1");
      await c.send({ t: "create", browserToken: token() });
      if (lastError(c) === "E_RATE_LIMITED") limited++;
      c.disconnect();
    }
    expect(limited).toBe(1);
    const other = env.connect("", "192.0.2.2");
    await other.send({ t: "create", browserToken: token() });
    expect(other.last()?.t).toBe("created");
  });

  it("treats one IPv6 /64 as one network", async () => {
    const env = testHub();
    const sockets = Array.from({ length: 21 }, (_, i) => env.connect("", `2001:db8:1:2::${i + 1}`));
    expect(sockets.filter((s) => s.closed).length).toBe(1);
    expect(lastError(sockets[20] as FakeClient)).toBe("E_RATE_LIMITED");
  });

  it("limits messages per socket", async () => {
    const env = testHub();
    const { sender } = await created(env);
    for (let i = 0; i < 60; i++) await sender.send({ t: "ping" });
    expect(lastError(sender)).toBe("E_RATE_LIMITED");
    expect(sender.closed).not.toBeNull();
  });

  it("fails cleanly when ICE credentials cannot be issued", async () => {
    const env = testHub({ ice: { issue: async () => Promise.reject(new Error("down")) } });
    const c = env.connect();
    await c.send({ t: "create", browserToken: token() });
    expect(lastError(c)).toBe("E_SIGNAL_UNREACHABLE");
    expect(env.hub.roomCount).toBe(0);
  });
});
