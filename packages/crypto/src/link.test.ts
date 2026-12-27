import { toBase64Url } from "@twocan/protocol";
import { describe, expect, it } from "vitest";
import { createFileHasher } from "./hash.ts";
import { formatLink, generateLinkSecret, parseLinkFragment } from "./link.ts";

const roomId = toBase64Url(new Uint8Array(12).fill(7));

describe("links", () => {
  it("puts room id and secret only in the fragment", () => {
    const secret = generateLinkSecret();
    const link = new URL(formatLink("https://usetwocan.pages.dev", { roomId, secret }));
    expect(link.pathname).toBe("/r");
    expect(link.search).toBe("");
    expect(link.hash.startsWith("#1.")).toBe(true);
    expect(parseLinkFragment(link.hash)).toEqual({ roomId, secret });
  });

  it("ignores any path on the origin", () => {
    expect(
      formatLink("https://example.com/some/page?x=1", { roomId, secret: new Uint8Array(16) }),
    ).toMatch(/^https:\/\/example\.com\/r#1\./);
  });

  it("rejects malformed fragments", () => {
    const secret = toBase64Url(new Uint8Array(16));
    for (const bad of [
      "",
      "#",
      `#2.${roomId}.${secret}`,
      `#1.${roomId}`,
      `#1.short.${secret}`,
      `#1.${roomId}.${secret}.x`,
      `#1.${roomId}.${secret.slice(0, -1)}B`,
    ]) {
      expect(parseLinkFragment(bad), bad).toBeNull();
    }
  });
});

describe("file hashing", () => {
  it("matches the official BLAKE3 test vector for empty input", () => {
    const h = createFileHasher();
    expect(h.digestHex()).toBe("af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262");
  });

  it("gives the same digest however the input is split", () => {
    const data = new Uint8Array(200_000);
    for (let i = 0; i < data.length; i += 65_536)
      crypto.getRandomValues(data.subarray(i, i + 65_536));
    const whole = createFileHasher();
    whole.update(data);
    const parts = createFileHasher();
    for (let i = 0; i < data.length; i += 65_536) parts.update(data.subarray(i, i + 65_536));
    expect(parts.digestHex()).toBe(whole.digestHex());
  });
});
