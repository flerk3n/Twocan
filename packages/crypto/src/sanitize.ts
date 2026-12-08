/**
 * Turns a path from the peer into safe path segments (RCV-6, docs/ARCHITECTURE.md §8).
 *
 * Total function: never throws, always returns at least one segment. Every returned segment is
 * non-empty, is not `.` or `..`, contains no separator, control or bidi character, has no
 * trailing dot or space, is not a Windows reserved name, and fits in 255 UTF-8 bytes.
 */

const MAX_SEGMENT_BYTES = 255;
const MAX_DEPTH = 32;
const FALLBACK_NAME = "unnamed";

// C0, DEL and C1 controls.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
// Bidi marks, embeddings, overrides and isolates (the "right-to-left override" filename trick),
// plus zero-width characters and the BOM, which make names look like something else.
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const FORBIDDEN = /[<>:"\\|?*]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

const encoder = new TextEncoder();
const utf8Length = (s: string) => encoder.encode(s).length;

export function sanitizeSegment(raw: string): string {
  let s = raw.normalize("NFC").replace(CONTROL, "").replace(INVISIBLE, "").replace(FORBIDDEN, "_");
  s = s.trim().replace(/[. ]+$/, "");
  if (s === "" || s === "." || s === "..") return "";
  if (WINDOWS_RESERVED.test(s)) s = `_${s}`;
  return truncateKeepingExtension(s);
}

/** Splits on `/`, drops empty and `.` segments, neutralizes `..`, and caps the depth. */
export function sanitizePath(raw: string): string[] {
  const segments: string[] = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    const clean = part === ".." ? "_" : sanitizeSegment(part);
    if (clean) segments.push(clean);
  }
  if (segments.length > MAX_DEPTH) {
    // Keep the file name; fold the excess folders into the deepest kept folder.
    const name = segments.pop() as string;
    const kept = segments.slice(0, MAX_DEPTH - 2);
    const folded = sanitizeSegment(segments.slice(MAX_DEPTH - 2).join("_"));
    return [...kept, folded || "_", name];
  }
  return segments.length > 0 ? segments : [FALLBACK_NAME];
}

/** Splits `name.ext` when the extension is short enough to be a real one. */
function splitExtension(name: string): [base: string, ext: string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 && name.length - dot <= 16 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

/** Cuts `base` by whole code points so `base + suffix` fits the segment limit. */
function fitWithSuffix(base: string, suffix: string): string {
  const budget = MAX_SEGMENT_BYTES - utf8Length(suffix);
  let out = "";
  let used = 0;
  for (const ch of base) {
    const n = utf8Length(ch);
    if (used + n > budget) break;
    out += ch;
    used += n;
  }
  return (out.replace(/[. ]+$/, "") || "_") + suffix;
}

function truncateKeepingExtension(name: string): string {
  if (utf8Length(name) <= MAX_SEGMENT_BYTES) return name;
  const [base, ext] = splitExtension(name);
  return fitWithSuffix(base, ext);
}

/**
 * `name (1).ext`, `name (2).ext`… until `isTaken` says no. The counter is never truncated away.
 * Comparison is up to the caller; pass a case-insensitive check for macOS and Windows folders.
 */
export function nextAvailableName(name: string, isTaken: (candidate: string) => boolean): string {
  if (!isTaken(name)) return name;
  const [base, ext] = splitExtension(name);
  for (let i = 1; ; i++) {
    const candidate = fitWithSuffix(base, ` (${i})${ext}`);
    if (!isTaken(candidate)) return candidate;
  }
}
