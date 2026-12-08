import { describe, expect, it } from "vitest";
import { SAS_EMOJI, sasEmoji } from "./sas.ts";

describe("SAS emoji", () => {
  it("has 64 distinct emoji and names", () => {
    expect(SAS_EMOJI).toHaveLength(64);
    expect(new Set(SAS_EMOJI.map(([e]) => e)).size).toBe(64);
    expect(new Set(SAS_EMOJI.map(([, n]) => n)).size).toBe(64);
  });

  it("maps 24 bits to 4 emoji, most significant first", () => {
    const out = sasEmoji(new Uint8Array([0b000000_00, 0b0001_0000, 0b10_111111]));
    expect(out.map((e) => e.name)).toEqual(["Dog", "Cat", "Lion", "Pin"]);
  });
});
