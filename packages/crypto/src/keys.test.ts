import { describe, expect, it } from "vitest";
import { utf8 } from "./bytes.ts";
import { confirmationTag, verifyConfirmation } from "./keys.ts";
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
