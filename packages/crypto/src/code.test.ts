import { describe, expect, it } from "vitest";
import {
  CODE_WORD_COUNT,
  codePassword,
  completeWord,
  expandWord,
  formatCode,
  generateCodeWords,
  normalizeCode,
  parseCode,
} from "./code.ts";
import { WORDLIST } from "./wordlist.ts";

describe("wordlist", () => {
  it("has 1296 unique lowercase words with unique 3-letter prefixes", () => {
    expect(WORDLIST).toHaveLength(1296);
    expect(new Set(WORDLIST).size).toBe(1296);
    expect(new Set(WORDLIST.map((w) => w.slice(0, 3))).size).toBe(1296);
    for (const w of WORDLIST) expect(w).toMatch(/^[a-z]+$/);
  });
});

describe("codes", () => {
  it("generates three list words and round-trips them", () => {
    const words = generateCodeWords();
    expect(words).toHaveLength(CODE_WORD_COUNT);
    expect(parseCode(formatCode(42, words))).toEqual({ nameplate: 42, words });
  });

  it("forgives spacing, case and separators", () => {
    const [a, b, c] = WORDLIST as [string, string, string];
    expect(parseCode(`  7  ${a.toUpperCase()} ${b}__${c} `)).toEqual({
      nameplate: 7,
      words: [a, b, c],
    });
    expect(normalizeCode(`7 - ${a}.${b} - ${c}`)).toBe(`7-${a}-${b}-${c}`);
  });

  it("expands unique three-letter prefixes", () => {
    expect(expandWord("aar")).toBe("aardvark");
    expect(expandWord("aardv")).toBe("aardvark");
    expect(expandWord("aax")).toBeUndefined();
    expect(expandWord("aa")).toBeUndefined();
    expect(parseCode("7 aar aba abb")).toEqual({
      nameplate: 7,
      words: ["aardvark", "abandoned", "abbreviate"],
    });
  });

  it("rejects malformed codes", () => {
    for (const bad of [
      "",
      "7",
      "0-aardvark-acid-abyss",
      "07-aardvark-acid-abyss",
      "100000-aardvark-acid-abyss",
      "7-aardvark-acid",
      "7-aardvark-acid-abyss-academy",
      "7-aardvark-acid-notaword",
      "x-aardvark-acid-abyss",
    ]) {
      expect(parseCode(bad), bad).toBeNull();
    }
  });

  it("autocompletes words", () => {
    expect(completeWord("ab", 3)).toEqual(["abandoned", "abbreviate", "abdomen"]);
    expect(completeWord("")).toEqual([]);
  });

  it("derives distinct passwords for distinct words", () => {
    expect(codePassword(["a", "b", "c"])).not.toEqual(codePassword(["a", "b", "d"]));
  });

  it("draws words roughly uniformly", () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 20_000; i++)
      for (const w of generateCodeWords()) counts.set(w, (counts.get(w) ?? 0) + 1);
    // 60,000 draws over 1,296 words: mean ≈ 46. A biased sampler would leave many words unseen.
    expect(counts.size).toBeGreaterThan(1290);
  });
});
