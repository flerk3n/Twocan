import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { constantTimeEqual, leb128, lvCat, lvSplit } from "./bytes.ts";

describe("byte helpers", () => {
  it("encodes LEB128 lengths", () => {
    expect([...leb128(0)]).toEqual([0]);
    expect([...leb128(127)]).toEqual([127]);
    expect([...leb128(128)]).toEqual([0x80, 1]);
    expect([...leb128(300)]).toEqual([0xac, 2]);
  });

  it("round-trips lvCat and lvSplit", () => {
    fc.assert(
      fc.property(fc.array(fc.uint8Array({ maxLength: 300 }), { maxLength: 6 }), (parts) => {
        expect(lvSplit(lvCat(...parts))).toEqual(parts);
      }),
    );
  });

  it("rejects truncated lv data", () => {
    expect(() => lvSplit(new Uint8Array([5, 1, 2]))).toThrow();
    expect(() => lvSplit(new Uint8Array([0x80]))).toThrow();
  });

  it("compares bytes", () => {
    expect(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});
