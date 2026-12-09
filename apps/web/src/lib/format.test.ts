import { describe, expect, it } from "vitest";
import { formatBytes, formatDuration, formatSpeed, percent, plural } from "./format.ts";

describe("format", () => {
  it("formats bytes with sensible precision", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1500)).toBe("1.50 KB");
    expect(formatBytes(12_345_678)).toBe("12.3 MB");
    expect(formatBytes(5_000_000_000)).toBe("5.00 GB");
    expect(formatBytes(512_000_000_000)).toBe("512 GB");
    expect(formatBytes(-1)).toBe("—");
  });

  it("formats speed and durations", () => {
    expect(formatSpeed(0)).toBe("—");
    expect(formatSpeed(25_000_000)).toBe("25.0 MB/s");
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(4_400)).toBe("4s");
    expect(formatDuration(125_000)).toBe("2m 05s");
    expect(formatDuration(3_725_000)).toBe("1h 02m");
  });

  it("clamps percentages and pluralizes", () => {
    expect(percent(5, 10)).toBe(50);
    expect(percent(20, 10)).toBe(100);
    expect(percent(0, 0)).toBe(0);
    expect(plural(1, "file", "files")).toBe("1 file");
    expect(plural(1200, "file", "files")).toBe("1,200 files");
  });
});
