import {
  fromBase64Url,
  LINK_SECRET_BYTES,
  LINK_VERSION,
  linkSecretSchema,
  roomIdSchema,
  toBase64Url,
} from "@twocan/protocol";
import { randomBytes } from "./random.ts";

/**
 * Share links: `https://<host>/r#<version>.<roomId>.<secret>` (D-021). Everything after `#`
 * stays in the browser, so no server ever receives the secret.
 */

export const RECEIVE_PATH = "/r";

export type LinkParts = {
  roomId: string;
  /** The CPace password, 16 random bytes. */
  secret: Uint8Array;
};

export function generateLinkSecret(): Uint8Array {
  return randomBytes(LINK_SECRET_BYTES);
}

export function formatLink(origin: string, { roomId, secret }: LinkParts): string {
  const base = new URL(RECEIVE_PATH, origin);
  return `${base.origin}${base.pathname}#${LINK_VERSION}.${roomId}.${toBase64Url(secret)}`;
}

/** Parses a URL fragment (with or without the leading `#`). Returns `null` unless valid. */
export function parseLinkFragment(fragment: string): LinkParts | null {
  const parts = fragment.replace(/^#/, "").split(".");
  if (parts.length !== 3) return null;
  const [version, roomId, secret] = parts as [string, string, string];
  if (version !== String(LINK_VERSION)) return null;
  if (!roomIdSchema.safeParse(roomId).success || !linkSecretSchema.safeParse(secret).success)
    return null;
  try {
    return { roomId, secret: fromBase64Url(secret) };
  } catch {
    return null;
  }
}
