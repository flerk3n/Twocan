import { describe, expect, it } from "vitest";
import { SIZE_BAND_EDGES, toBand } from "./bands.ts";

describe("toBand", () => {
  it("puts values below the first edge in band 0 and above the last in the open band", () => {
    expect(toBand(0, SIZE_BAND_EDGES)).toBe(0);
    expect(toBand(9_999_999, SIZE_BAND_EDGES)).toBe(0);
    expect(toBand(10_000_000, SIZE_BAND_EDGES)).toBe(1);
    expect(toBand(500_000_000_000, SIZE_BAND_EDGES)).toBe(SIZE_BAND_EDGES.length);
  });
});
