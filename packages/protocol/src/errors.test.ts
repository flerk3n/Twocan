import { describe, expect, it } from "vitest";
import { ERROR_CODES, isErrorCode } from "./errors.ts";

describe("error codes", () => {
  it("are unique", () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });

  it("all use the E_ prefix and upper snake case", () => {
    for (const code of ERROR_CODES) {
      expect(code).toMatch(/^E_[A-Z]+(_[A-Z]+)*$/);
    }
  });

  it("narrows only known codes", () => {
    expect(isErrorCode("E_ROOM_FULL")).toBe(true);
    expect(isErrorCode("E_NOPE")).toBe(false);
    expect(isErrorCode(42)).toBe(false);
  });
});
