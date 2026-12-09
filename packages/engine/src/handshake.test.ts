import { codePassword, sasEmoji, utf8 } from "@twocan/crypto";
import { toBase64Url } from "@twocan/protocol";
import { describe, expect, it } from "vitest";
import { type HandshakeResult, runHandshake, type SignalLink } from "./handshake.ts";

const roomId = toBase64Url(new Uint8Array(12).fill(1));
const sid = toBase64Url(new Uint8Array(16).fill(2));

/** Two links joined like the signal server joins them: ordered, async, opaque. */
function linkPair(
  tamper?: (payload: Uint8Array, from: "sender" | "receiver") => Uint8Array | null,
) {
  const make = (from: "sender" | "receiver") => {
    let handler: ((p: Uint8Array) => void) | undefined;
    const queued: Uint8Array[] = [];
    const link: SignalLink & { peer?: { receive(p: Uint8Array): void }; sent: number } = {
      sent: 0,
      send(payload) {
        link.sent++;
        const out = tamper ? tamper(new Uint8Array(payload), from) : new Uint8Array(payload);
        if (out) setImmediate(() => link.peer?.receive(out));
      },
      onPayload(h) {
        handler = h;
        for (const p of queued.splice(0)) h(p);
      },
    };
    const receive = (p: Uint8Array) => (handler ? handler(p) : queued.push(p));
    return { link, receive };
  };
  const s = make("sender");
  const r = make("receiver");
  s.link.peer = { receive: r.receive };
  r.link.peer = { receive: s.receive };
  return { sender: s.link, receiver: r.link };
}

describe("handshake", () => {
  it("gives both sides the same keys and emoji with a link secret", async () => {
    const links = linkPair();
    const password = new Uint8Array(16).fill(7);
    const [s, r] = await Promise.all([
      runHandshake({
        role: "sender",
        password: { link: password },
        roomId,
        sid,
        link: links.sender,
      }),
      runHandshake({
        role: "receiver",
        password: { mode: "link", value: password },
        roomId,
        sid,
        link: links.receiver,
      }),
    ]);
    expect(s.secrets.transcriptHash).toEqual(r.secrets.transcriptHash);
    expect(sasEmoji(s.secrets.sas)).toEqual(sasEmoji(r.secrets.sas));
  });

  it("works with a spoken code when the sender offers both", async () => {
    const links = linkPair();
    const code = codePassword(["aardvark", "abandoned", "abbreviate"]);
    const [s, r] = await Promise.all([
      runHandshake({
        role: "sender",
        password: { link: new Uint8Array(16), code },
        roomId,
        sid,
        link: links.sender,
      }),
      runHandshake({
        role: "receiver",
        password: { mode: "code", value: code },
        roomId,
        sid,
        link: links.receiver,
      }),
    ]);
    expect(s.secrets.data).toEqual(r.secrets.data);
  });

  it("refuses code mode when the sender has no code", async () => {
    const links = linkPair();
    const code = codePassword(["aardvark", "abandoned", "abbreviate"]);
    const sender = runHandshake({
      role: "sender",
      password: { link: new Uint8Array(16) },
      roomId,
      sid,
      link: links.sender,
    });
    void runHandshake({
      role: "receiver",
      password: { mode: "code", value: code },
      roomId,
      sid,
      link: links.receiver,
    });
    await expect(sender).rejects.toMatchObject({ code: "E_BAD_CODE" });
  });

  it("tells the sender when the code is wrong, without the sender confirming", async () => {
    const links = linkPair();
    const sender = runHandshake({
      role: "sender",
      password: { link: utf8("right") },
      roomId,
      sid,
      link: links.sender,
    });
    const receiver = runHandshake({
      role: "receiver",
      password: { mode: "link", value: utf8("wrong") },
      roomId,
      sid,
      link: links.receiver,
    });
    await expect(sender).rejects.toMatchObject({ code: "E_BAD_CODE" });
    // The sender sent only its CPace message; it never confirmed to a wrong peer.
    expect(links.sender.sent).toBe(1);
    // The receiver learns from the signal server's `error E_BAD_CODE` after the sender rejects it.
    const pending = await Promise.race([
      receiver.then(
        () => "settled",
        () => "settled",
      ),
      Promise.resolve("pending"),
    ]);
    expect(pending).toBe("pending");
  });

  it("binds the keys to the room and session", async () => {
    const links = linkPair();
    const password = utf8("same");
    const other = toBase64Url(new Uint8Array(12).fill(9));
    const sender = runHandshake({
      role: "sender",
      password: { link: password },
      roomId,
      sid,
      link: links.sender,
    });
    void runHandshake({
      role: "receiver",
      password: { mode: "link", value: password },
      roomId: other,
      sid,
      link: links.receiver,
    });
    await expect(sender).rejects.toMatchObject({ code: "E_BAD_CODE" });
  });

  it("rejects a tampered CPace message", async () => {
    const links = linkPair((p, from) => {
      if (from === "receiver" && p[0] === 1) p[5] = (p[5] as number) ^ 0xff;
      return p;
    });
    const password = utf8("pw");
    const sender = runHandshake({
      role: "sender",
      password: { link: password },
      roomId,
      sid,
      link: links.sender,
    });
    void runHandshake({
      role: "receiver",
      password: { mode: "link", value: password },
      roomId,
      sid,
      link: links.receiver,
    });
    await expect(sender).rejects.toMatchObject({
      code: expect.stringMatching(/E_BAD_CODE|E_INTEGRITY/),
    });
  });

  it("rejects unknown payloads", async () => {
    const links = linkPair();
    const sender = runHandshake({
      role: "sender",
      password: { link: utf8("pw") },
      roomId,
      sid,
      link: links.sender,
    });
    links.receiver.send(new Uint8Array([99, 1, 2]));
    await expect(sender).rejects.toMatchObject({ code: "E_INTEGRITY" });
  });
});

describe("sealed signaling", () => {
  async function paired(tamper?: Parameters<typeof linkPair>[0]) {
    const links = linkPair(tamper);
    const password = utf8("pw");
    const [s, r]: HandshakeResult[] = await Promise.all([
      runHandshake({
        role: "sender",
        password: { link: password },
        roomId,
        sid,
        link: links.sender,
      }),
      runHandshake({
        role: "receiver",
        password: { mode: "link", value: password },
        roomId,
        sid,
        link: links.receiver,
      }),
    ]);
    return { s: s as HandshakeResult, r: r as HandshakeResult };
  }

  it("carries SDP and ICE messages both ways, in order", async () => {
    const { s, r } = await paired();
    const atReceiver: unknown[] = [];
    const atSender: unknown[] = [];
    r.signaling.onMessage((m) => atReceiver.push(m));
    s.signaling.onMessage((m) => atSender.push(m));
    await s.signaling.send({ t: "offer", sdp: "v=0..." });
    await s.signaling.send({ t: "candidate", candidate: "a" });
    await r.signaling.send({ t: "answer", sdp: "v=0..." });
    await new Promise((x) => setTimeout(x, 20));
    expect(atReceiver).toEqual([
      { t: "offer", sdp: "v=0..." },
      { t: "candidate", candidate: "a" },
    ]);
    expect(atSender).toEqual([{ t: "answer", sdp: "v=0..." }]);
  });

  it("keeps messages that arrive before a handler is set", async () => {
    const { s, r } = await paired();
    await s.signaling.send({ t: "offer", sdp: "x" });
    await new Promise((x) => setTimeout(x, 20));
    const got: unknown[] = [];
    r.signaling.onMessage((m) => got.push(m));
    expect(got).toEqual([{ t: "offer", sdp: "x" }]);
  });

  it("reports tampered sealed messages instead of delivering them", async () => {
    let armed = false;
    const { s, r } = await paired((p) => {
      if (armed && p[0] === 3) p[p.length - 1] = (p[p.length - 1] as number) ^ 1;
      return p;
    });
    armed = true;
    const got: unknown[] = [];
    const errors: string[] = [];
    r.signaling.onMessage(
      (m) => got.push(m),
      (e) => errors.push(e.code),
    );
    await s.signaling.send({ t: "offer", sdp: "x" });
    await new Promise((x) => setTimeout(x, 20));
    expect(got).toEqual([]);
    expect(errors).toEqual(["E_INTEGRITY"]);
  });
});
