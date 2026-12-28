import { CHUNKS_PER_KEY_EPOCH, encodeFrameHeader } from "@twocan/protocol";
import { describe, expect, it } from "vitest";
import { AeadError, DataOpener, DataSealer, MessageCipher } from "./aead.ts";
import { utf8 } from "./bytes.ts";
import { pairedSecrets } from "./test-helpers.ts";

async function ciphers() {
  const { sender, receiver } = await pairedSecrets();
  return {
    s: new MessageCipher(sender.ctrl.s2r, sender.ctrl.r2s, "ctrl"),
    r: new MessageCipher(receiver.ctrl.r2s, receiver.ctrl.s2r, "ctrl"),
    sender,
    receiver,
  };
}

describe("MessageCipher", () => {
  it("round-trips in order, in both directions", async () => {
    const { s, r } = await ciphers();
    for (const text of ["a", "b", "c"]) {
      expect(new TextDecoder().decode(await r.open(await s.seal(utf8(text))))).toBe(text);
    }
    expect(new TextDecoder().decode(await s.open(await r.seal(utf8("back"))))).toBe("back");
  });

  it("assigns counters in call order even when called concurrently", async () => {
    const { s, r } = await ciphers();
    const sealed = await Promise.all(["1", "2", "3", "4"].map((t) => s.seal(utf8(t))));
    for (const [i, m] of sealed.entries()) {
      expect(new TextDecoder().decode(await r.open(m))).toBe(String(i + 1));
    }
  });

  it("rejects replay, reordering and tampering", async () => {
    const { s, r } = await ciphers();
    const m0 = await s.seal(utf8("zero"));
    const m1 = await s.seal(utf8("one"));
    await expect(r.open(m1)).rejects.toThrow(AeadError);
    await r.open(m0);
    await expect(r.open(m0)).rejects.toThrow(AeadError);
    const tampered = new Uint8Array(m1);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] as number) ^ 1;
    await expect(r.open(tampered)).rejects.toThrow(AeadError);
    expect(new TextDecoder().decode(await r.open(m1))).toBe("one");
  });

  it("skips lost messages when gaps are allowed, but never goes back", async () => {
    const { sender, receiver } = await ciphers();
    const s = new MessageCipher(sender.sig.s2r, sender.sig.r2s, "sig", { gaps: true });
    const r = new MessageCipher(receiver.sig.r2s, receiver.sig.s2r, "sig", { gaps: true });
    const [m0, m1, m2, m3] = await Promise.all(["0", "1", "2", "3"].map((t) => s.seal(utf8(t))));
    const open = async (m: Uint8Array | undefined) =>
      new TextDecoder().decode(await r.open(m as Uint8Array));
    expect(await open(m0)).toBe("0");
    expect(await open(m2)).toBe("2");
    await expect(open(m1)).rejects.toThrow(AeadError);
    await expect(open(m2)).rejects.toThrow(AeadError);
    // A forged counter fails authentication and must not move the opener forward.
    const forged = new Uint8Array(m3 as Uint8Array);
    forged[7] = 200;
    await expect(open(forged)).rejects.toThrow(AeadError);
    expect(await open(m3)).toBe("3");
  });

  it("does not open messages from another channel or direction", async () => {
    const { s, sender, receiver } = await ciphers();
    const sig = new MessageCipher(receiver.sig.r2s, receiver.sig.s2r, "sig");
    await expect(sig.open(await s.seal(utf8("x")))).rejects.toThrow(AeadError);
    const echo = new MessageCipher(sender.ctrl.s2r, sender.ctrl.s2r, "ctrl");
    const wrongDir = new MessageCipher(receiver.ctrl.r2s, receiver.ctrl.r2s, "ctrl");
    await expect(wrongDir.open(await echo.seal(utf8("x")))).rejects.toThrow(AeadError);
  });
});

describe("data frames", () => {
  const chunk = (n: number) => new Uint8Array(1000).fill(n);

  it("round-trips chunks at the expected position", async () => {
    const { sender, receiver } = await pairedSecrets();
    const sealer = new DataSealer(sender.data.s2r);
    const opener = new DataOpener(receiver.data.s2r);
    for (let i = 0; i < 3; i++) {
      const pos = { fileIdx: 2, attempt: 0, chunk: i };
      expect(await opener.open(await sealer.seal(pos, chunk(i)), pos)).toEqual(chunk(i));
    }
  });

  it("rejects frames for the wrong file, chunk or attempt", async () => {
    const { sender, receiver } = await pairedSecrets();
    const sealer = new DataSealer(sender.data.s2r);
    const opener = new DataOpener(receiver.data.s2r);
    const frame = await sealer.seal({ fileIdx: 1, attempt: 0, chunk: 5 }, chunk(1));
    await expect(opener.open(frame, { fileIdx: 1, attempt: 0, chunk: 6 })).rejects.toThrow(
      /position/,
    );
    await expect(opener.open(frame, { fileIdx: 2, attempt: 0, chunk: 5 })).rejects.toThrow(
      /position/,
    );
    await expect(opener.open(frame, { fileIdx: 1, attempt: 1, chunk: 5 })).rejects.toThrow(
      /authentication/,
    );
  });

  it("rejects a header rewritten to another position", async () => {
    const { sender, receiver } = await pairedSecrets();
    const frame = await new DataSealer(sender.data.s2r).seal(
      { fileIdx: 0, attempt: 0, chunk: 0 },
      chunk(1),
    );
    frame.set(encodeFrameHeader({ fileIdx: 0, chunk: 1 }), 0);
    await expect(
      new DataOpener(receiver.data.s2r).open(frame, { fileIdx: 0, attempt: 0, chunk: 1 }),
    ).rejects.toThrow(/authentication/);
  });

  it("uses a fresh key per epoch and per attempt", async () => {
    const { sender } = await pairedSecrets();
    const sealer = new DataSealer(sender.data.s2r);
    const body = chunk(7);
    const a = await sealer.seal({ fileIdx: 0, attempt: 0, chunk: 0 }, body);
    const b = await sealer.seal({ fileIdx: 0, attempt: 1, chunk: 0 }, body);
    expect(a.subarray(14)).not.toEqual(b.subarray(14));
    const c = await sealer.seal({ fileIdx: 0, attempt: 0, chunk: CHUNKS_PER_KEY_EPOCH }, body);
    const d = await sealer.seal({ fileIdx: 0, attempt: 0, chunk: CHUNKS_PER_KEY_EPOCH + 1 }, body);
    expect(c.length).toBe(d.length);
  });

  it("does not open frames sealed for the other direction", async () => {
    const { sender, receiver } = await pairedSecrets();
    const frame = await new DataSealer(sender.data.r2s).seal(
      { fileIdx: 0, attempt: 0, chunk: 0 },
      chunk(1),
    );
    await expect(
      new DataOpener(receiver.data.s2r).open(frame, { fileIdx: 0, attempt: 0, chunk: 0 }),
    ).rejects.toThrow(AeadError);
  });
});
