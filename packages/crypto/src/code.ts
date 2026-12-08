import { MAX_NAMEPLATE } from "@twocan/protocol";
import { utf8 } from "./bytes.ts";
import { randomInt } from "./random.ts";
import { WORDLIST } from "./wordlist.ts";

/**
 * Spoken codes: `<nameplate>-<word>-<word>-<word>`, e.g. `7-otter-crisp-lamp` (D-022).
 * Only the nameplate goes to the signal server; the words are the CPace password.
 */

export const CODE_WORD_COUNT = 3;

const WORD_INDEX = new Map(WORDLIST.map((w, i) => [w, i]));
const PREFIX_INDEX = new Map(WORDLIST.map((w) => [w.slice(0, 3), w]));

export type ParsedCode = {
  nameplate: number;
  words: readonly string[];
};

export function generateCodeWords(): string[] {
  return Array.from(
    { length: CODE_WORD_COUNT },
    () => WORDLIST[randomInt(WORDLIST.length)] as string,
  );
}

export function formatCode(nameplate: number, words: readonly string[]): string {
  return [String(nameplate), ...words].join("-");
}

/**
 * Lowercases, trims, and turns any run of spaces, dashes, dots or underscores into one dash.
 * Typed three-letter prefixes are expanded to their unique word.
 */
export function normalizeCode(input: string): string {
  const parts = input
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .split(/[\s\-_.]+/)
    .filter(Boolean);
  return parts.map((p, i) => (i === 0 ? p : (expandWord(p) ?? p))).join("-");
}

/** Parses a code typed by a person. Returns `null` unless it is fully valid. */
export function parseCode(input: string): ParsedCode | null {
  const [head, ...words] = normalizeCode(input).split("-");
  if (!head || !/^[1-9]\d{0,4}$/.test(head)) return null;
  const nameplate = Number(head);
  if (nameplate > MAX_NAMEPLATE) return null;
  if (words.length !== CODE_WORD_COUNT || !words.every((w) => WORD_INDEX.has(w))) return null;
  return { nameplate, words };
}

/** The CPace password for a code's words. */
export function codePassword(words: readonly string[]): Uint8Array {
  return utf8(`twocan-code:${words.join("-")}`);
}

/** Full word for an exact word or a unique three-letter (or longer) prefix. */
export function expandWord(prefix: string): string | undefined {
  if (WORD_INDEX.has(prefix)) return prefix;
  if (prefix.length < 3) return undefined;
  const word = PREFIX_INDEX.get(prefix.slice(0, 3));
  return word?.startsWith(prefix) ? word : undefined;
}

/** Words starting with `prefix`, for autocomplete. */
export function completeWord(prefix: string, limit = 5): string[] {
  const p = prefix.toLowerCase();
  if (!p) return [];
  const out: string[] = [];
  for (const w of WORDLIST) {
    if (w.startsWith(p)) {
      out.push(w);
      if (out.length >= limit) break;
    }
  }
  return out;
}
