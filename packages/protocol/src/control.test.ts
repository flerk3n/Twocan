import { describe, expect, it } from "vitest";
import { controlMessageSchema } from "./control.ts";
import { toBase64Url } from "./encoding.ts";

const batchId = toBase64Url(new Uint8Array(16));

describe("control messages", () => {
  it("accepts a manifest page", () => {
    const m = {
      t: "manifest",
      batchId,
      part: 0,
      parts: 1,
      totalFiles: 1,
      totalBytes: 10,
      files: [{ idx: 0, path: "a/b.txt", size: 10, mime: "text/plain", lastModified: 0 }],
    };
    expect(controlMessageSchema.safeParse(m).success).toBe(true);
  });

  it("accepts sizes beyond 4 GiB and rejects unsafe integers", () => {
    const end = (size: number) => ({ t: "file-end", idx: 0, size, blake3: "0".repeat(64) });
    expect(controlMessageSchema.safeParse(end(500_000_000_000)).success).toBe(true);
    expect(controlMessageSchema.safeParse(end(2 ** 53)).success).toBe(false);
  });

  it("rejects bad hashes, negative offsets and oversize pages", () => {
    expect(
      controlMessageSchema.safeParse({ t: "file-end", idx: 0, size: 1, blake3: "XYZ" }).success,
    ).toBe(false);
    expect(controlMessageSchema.safeParse({ t: "resume-from", idx: 0, offset: -1 }).success).toBe(
      false,
    );
    const file = { idx: 0, path: "a", size: 0, mime: "", lastModified: 0 };
    const page = {
      t: "manifest",
      batchId,
      part: 0,
      parts: 1,
      totalFiles: 1001,
      totalBytes: 0,
      files: Array(1001).fill(file),
    };
    expect(controlMessageSchema.safeParse(page).success).toBe(false);
  });

  it("accepts all or an explicit list on accept", () => {
    expect(controlMessageSchema.safeParse({ t: "accept", batchId, files: "all" }).success).toBe(
      true,
    );
    expect(controlMessageSchema.safeParse({ t: "accept", batchId, files: [0, 2] }).success).toBe(
      true,
    );
    expect(controlMessageSchema.safeParse({ t: "accept", batchId, files: [] }).success).toBe(false);
  });
});
