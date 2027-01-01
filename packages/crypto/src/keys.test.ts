import { bytesToHex as hex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { MessageCipher } from "./aead.ts";
import { utf8 } from "./bytes.ts";
import { confirmationTag, deriveBatchSecrets, verifyConfirmation } from "./keys.ts";
import { pairedSecrets } from "./test-helpers.ts";

describe("key schedule", () => {
  it("gives both sides the same secrets", async () => {
    const { sender, receiver } = await pairedSecrets();
    expect(sender.transcriptHash).toEqual(receiver.transcriptHash);
    expect(sender.data).toEqual(receiver.data);
    expect(sender.sas).toEqual(receiver.sas);
  });

  it("keeps directions and purposes separate", async () => {
    const { sender } = await pairedSecrets();
    expect(sender.data.s2r).not.toEqual(sender.data.r2s);
    expect(sender.confirm.sender).not.toEqual(sender.confirm.receiver);
  });

  it("confirms keys when passwords match", async () => {
    const { sender, receiver } = await pairedSecrets();
    expect(verifyConfirmation(sender, "receiver", confirmationTag(receiver, "receiver"))).toBe(
      true,
    );
    expect(verifyConfirmation(receiver, "sender", confirmationTag(sender, "sender"))).toBe(true);
  });

  it("fails confirmation when passwords differ", async () => {
    const { sender, receiver } = await pairedSecrets(
      utf8("otter-crisp-lamp"),
      utf8("otter-crisp-lump"),
    );
    expect(verifyConfirmation(sender, "receiver", confirmationTag(receiver, "receiver"))).toBe(
      false,
    );
  });

  it("does not accept a tag reflected back from the other role", async () => {
    const { sender } = await pairedSecrets();
    expect(verifyConfirmation(sender, "receiver", confirmationTag(sender, "sender"))).toBe(false);
  });
});

describe("keys for later batches", () => {
  it("leaves the first batch on the session's own keys", async () => {
    const { sender } = await pairedSecrets();
    expect(await deriveBatchSecrets(sender, 0)).toEqual({ ctrl: sender.ctrl, data: sender.data });
  });

  // Computed with a separate HKDF, written in Python.
  it("matches fixed vectors", async () => {
    const { sender } = await pairedSecrets();
    const session = { ...sender, batches: new Uint8Array(32).fill(7) };
    const two = await deriveBatchSecrets(session, 2);
    expect(hex(two.data.s2r)).toBe(
      "cf06d5fb30b5f5a2bbbc8e84dc2732b10799900c4f13e521cffcd7909045b968",
    );
    expect(hex(two.data.r2s)).toBe(
      "411b5b658dcf8dc79d7a741ae8b7ff8e6be7dd16840d2e4286df569cd1958d33",
    );
  });

  it("gives both sides the same keys, and every batch and direction its own", async () => {
    const { sender, receiver } = await pairedSecrets();
    const seen = new Set<string>([hex(sender.data.s2r), hex(sender.data.r2s)]);
    for (const batch of [1, 2, 3]) {
      const s = await deriveBatchSecrets(sender, batch);
      const r = await deriveBatchSecrets(receiver, batch);
      expect(s.data).toEqual(r.data);
      seen.add(hex(s.data.s2r)).add(hex(s.data.r2s));
      const out = new MessageCipher(s.ctrl.s2r, s.ctrl.r2s, "ctrl");
      const into = new MessageCipher(r.ctrl.r2s, r.ctrl.s2r, "ctrl");
      expect(hex(await into.open(await out.seal(utf8("hi"))))).toBe(hex(utf8("hi")));
    }
    expect(seen.size).toBe(8);
  });

  it("does not open a message sealed for another batch", async () => {
    const { sender, receiver } = await pairedSecrets();
    const one = await deriveBatchSecrets(sender, 1);
    const two = await deriveBatchSecrets(receiver, 2);
    const out = new MessageCipher(one.ctrl.s2r, one.ctrl.r2s, "ctrl");
    const into = new MessageCipher(two.ctrl.r2s, two.ctrl.s2r, "ctrl");
    await expect(into.open(await out.seal(utf8("hi")))).rejects.toThrow("authentication failed");
  });
});
