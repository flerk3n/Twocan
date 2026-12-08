import { describe, expect, it } from "vitest";
import { base64UrlLength, fromBase64Url, toBase64Url } from "./encoding.ts";

const bytes = (...xs: number[]) => Uint8Array.from(xs);

describe("base64url", () => {
  it("matches RFC 4648 test vectors (unpadded, url alphabet)", () => {
    const enc = new TextEncoder();
    const cases: [string, string][] = [
      ["", ""],
      ["f", "Zg"],
      ["fo", "Zm8"],
      ["foo", "Zm9v"],
      ["foob", "Zm9vYg"],
      ["fooba", "Zm9vYmE"],
      ["foobar", "Zm9vYmFy"],
    ];
    for (const [plain, encoded] of cases) {
      expect(toBase64Url(enc.encode(plain))).toBe(encoded);
      expect(fromBase64Url(encoded)).toEqual(enc.encode(plain));
    }
  });

  it("uses - and _ instead of + and /", () => {
    expect(toBase64Url(bytes(0xfb, 0xff))).toBe("-_8");
  });

  it("round-trips random data of every small length", () => {
    for (let len = 0; len < 64; len++) {
      const data = crypto.getRandomValues(new Uint8Array(len));
      const text = toBase64Url(data);
      expect(text).toHaveLength(base64UrlLength(len));
      expect(fromBase64Url(text)).toEqual(data);
    }
  });

  it("rejects padding, bad characters, bad lengths and non-canonical tails", () => {
    expect(() => fromBase64Url("Zg==")).toThrow();
    expect(() => fromBase64Url("Zm9+")).toThrow();
    expect(() => fromBase64Url("Z")).toThrow();
    expect(() => fromBase64Url("Zh")).toThrow(); // same bytes as "Zg" with stray low bits
    expect(() => fromBase64Url("Zé")).toThrow();
  });
});
