import { randomBytes } from "@twocan/crypto";
import { toBase64Url, tokenSchema } from "@twocan/protocol";

const KEY = "twocan-browser-token";

/**
 * Anonymous random token used only to count this browser's monthly relay allowance (D-046).
 * Not tied to a person; clearing site data creates a new one.
 */
export function browserToken(): string {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored && tokenSchema.safeParse(stored).success) return stored;
    const fresh = toBase64Url(randomBytes(16));
    localStorage.setItem(KEY, fresh);
    return fresh;
  } catch {
    return toBase64Url(randomBytes(16));
  }
}
