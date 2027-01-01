import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 as nodeCrc32 } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { crc32 } from "./crc32.ts";
import { zip } from "./zip.ts";

const dir = mkdtempSync(join(tmpdir(), "twocan-zip-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const entry = (path: string, text: string, lastModified = Date.UTC(2026, 5, 1, 12)) => {
  const bytes = new TextEncoder().encode(text);
  return { path, file: new Blob([bytes]), crc32: crc32(bytes), lastModified };
};

/** Has Python's zipfile check every checksum and say what is inside. */
function inspect(path: string): { name: string; size: number; text: string | null }[] {
  const script = `
import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
print(json.dumps([{"name": i.filename, "size": i.file_size,
  "text": z.read(i).decode() if i.file_size < 1000 else None} for i in z.infolist()]))`;
  return JSON.parse(
    execFileSync("python3", ["-c", script, path], { maxBuffer: 1 << 26 }).toString(),
  );
}

describe("crc32", () => {
  it("matches zlib, also in pieces", () => {
    const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7919) & 255);
    expect(crc32(bytes)).toBe(nodeCrc32(bytes));
    expect(crc32(bytes.subarray(1234), crc32(bytes.subarray(0, 1234)))).toBe(nodeCrc32(bytes));
  });
});

describe("zip", () => {
  it("opens elsewhere, with folders, unicode names and empty files", async () => {
    const path = join(dir, "small.zip");
    const files = [entry("Trip/día 1/a.txt", "hello"), entry("Trip/empty", ""), entry("b", "x", 0)];
    writeFileSync(path, new Uint8Array(await zip(files).arrayBuffer()));
    expect(inspect(path)).toEqual([
      { name: "Trip/día 1/a.txt", size: 5, text: "hello" },
      { name: "Trip/empty", size: 0, text: "" },
      { name: "b", size: 1, text: "x" },
    ]);
  });

  it("switches to the large format for very many files", async () => {
    const path = join(dir, "many.zip");
    const one = entry("f", "1");
    const files = Array.from({ length: 70_000 }, (_, i) => ({ ...one, path: `f${i}` }));
    writeFileSync(path, new Uint8Array(await zip(files).arrayBuffer()));
    expect(inspect(path)).toHaveLength(70_000);
  }, 30_000);

  it("writes sizes and offsets past 4 GB", async () => {
    const size = 5_000_000_000;
    const parts: { size: number; bytes: Uint8Array }[] = [];
    const Real = globalThis.Blob;
    // Keeps the headers and skips the contents, so the test needs no 5 GB.
    globalThis.Blob = class {
      constructor(all: (Uint8Array | { size: number })[]) {
        for (const p of all)
          parts.push(
            p instanceof Uint8Array
              ? { size: p.length, bytes: p }
              : { size: p.size, bytes: new Uint8Array() },
          );
      }
    } as unknown as typeof Blob;
    try {
      const big = { size } as Blob;
      zip([
        { path: "big", file: big, crc32: 1, lastModified: 0 },
        { path: "after", file: { size: 3 } as Blob, crc32: 2, lastModified: 0 },
      ]);
    } finally {
      globalThis.Blob = Real;
    }
    const path = join(dir, "big.zip");
    const script = `
import json, sys
at = 0
with open(sys.argv[1], "wb") as f:
  for size, data in json.load(sys.stdin):
    f.seek(at); f.write(bytes.fromhex(data)); at += size
import zipfile
print(json.dumps([[i.filename, i.file_size, i.header_offset] for i in zipfile.ZipFile(sys.argv[1]).infolist()]))`;
    const input = JSON.stringify(parts.map((p) => [p.size, Buffer.from(p.bytes).toString("hex")]));
    const listed = JSON.parse(execFileSync("python3", ["-c", script, path], { input }).toString());
    const firstHeader = (parts[0] as { size: number }).size;
    expect(listed).toEqual([
      ["big", size, 0],
      ["after", 3, firstHeader + size],
    ]);
  });
});
