import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nextAvailableName, sanitizePath, sanitizeSegment } from "./sanitize.ts";

const bytes = (s: string) => new TextEncoder().encode(s).length;
const UNSAFE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting their absence
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff<>:"\\|?*/]/;

function assertSafe(segments: string[]) {
  expect(segments.length).toBeGreaterThan(0);
  for (const s of segments) {
    expect(s).not.toBe("");
    expect(s).not.toBe(".");
    expect(s).not.toBe("..");
    expect(s).not.toMatch(UNSAFE);
    expect(s).not.toMatch(/[. ]$/);
    expect(s).not.toMatch(/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i);
    expect(bytes(s)).toBeLessThanOrEqual(255);
    expect(s).toBe(s.normalize("NFC"));
    expect(s.isWellFormed()).toBe(true);
  }
}

describe("sanitizePath", () => {
  it("keeps ordinary paths", () => {
    expect(sanitizePath("photos/2026/beach.jpg")).toEqual(["photos", "2026", "beach.jpg"]);
    expect(sanitizePath("résumé final.pdf")).toEqual(["résumé final.pdf"]);
    expect(sanitizePath("日本語/ファイル.txt")).toEqual(["日本語", "ファイル.txt"]);
  });

  it("cannot escape the chosen folder", () => {
    expect(sanitizePath("../../etc/passwd")).toEqual(["_", "_", "etc", "passwd"]);
    expect(sanitizePath("/etc/passwd")).toEqual(["etc", "passwd"]);
    expect(sanitizePath("a/./b//c")).toEqual(["a", "b", "c"]);
    expect(sanitizePath("C:\\Windows\\system32")).toEqual(["C__Windows_system32"]);
    expect(sanitizePath("..")).toEqual(["_"]);
  });

  it("strips bidi tricks that fake an extension", () => {
    // "invoice\u202Efdp.exe" renders as "invoiceexe.pdf".
    expect(sanitizePath("invoice\u202efdp.exe")).toEqual(["invoicefdp.exe"]);
  });

  it("neutralizes Windows reserved names and trailing dots", () => {
    expect(sanitizeSegment("CON")).toBe("_CON");
    expect(sanitizeSegment("nul.txt")).toBe("_nul.txt");
    expect(sanitizeSegment("report. . ")).toBe("report");
    expect(sanitizeSegment("console.log")).toBe("console.log");
  });

  it("falls back to a name when nothing usable is left", () => {
    expect(sanitizePath("")).toEqual(["unnamed"]);
    expect(sanitizePath("///")).toEqual(["unnamed"]);
    expect(sanitizePath("\u202e\u0000")).toEqual(["unnamed"]);
  });

  it("truncates to 255 bytes, keeps the extension and never splits a character", () => {
    const [long] = sanitizePath(`${"😀".repeat(100)}.jpeg`);
    expect(long).toBeDefined();
    expect(bytes(long as string)).toBeLessThanOrEqual(255);
    expect(long).toMatch(/\.jpeg$/);
    expect((long as string).isWellFormed()).toBe(true);
  });

  it("caps folder depth but keeps the file name", () => {
    const deep = `${Array.from({ length: 100 }, (_, i) => `d${i}`).join("/")}/file.txt`;
    const out = sanitizePath(deep);
    expect(out.length).toBeLessThanOrEqual(32);
    expect(out.at(-1)).toBe("file.txt");
    assertSafe(out);
  });

  it("is safe for any input", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 600 }), (s) =>
        assertSafe(sanitizePath(s)),
      ),
      {
        numRuns: 2000,
      },
    );
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("..", ".", "", "a", "CON", " ", "\u202e", "x."), {
          maxLength: 40,
        }),
        (p) => assertSafe(sanitizePath(p.join("/"))),
      ),
    );
  });
});

describe("nextAvailableName", () => {
  it("numbers duplicates before the extension", () => {
    const taken = new Set(["a.txt", "a (1).txt"]);
    expect(nextAvailableName("a.txt", (n) => taken.has(n))).toBe("a (2).txt");
    expect(nextAvailableName("b.txt", (n) => taken.has(n))).toBe("b.txt");
    expect(nextAvailableName("README", (n) => n === "README")).toBe("README (1)");
  });

  it("terminates for names already at the length limit", () => {
    const name = sanitizeSegment(`${"x".repeat(300)}.bin`);
    const taken = new Set([name]);
    const next = nextAvailableName(name, (n) => taken.has(n));
    expect(next).not.toBe(name);
    expect(next).toMatch(/ \(1\)\.bin$/);
    expect(bytes(next)).toBeLessThanOrEqual(255);
  });
});
