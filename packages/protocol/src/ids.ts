import { z } from "zod";
import { base64UrlLength } from "./encoding.ts";

/** Random identifier sizes in bytes. See docs/ARCHITECTURE.md §4. */
export const ROOM_ID_BYTES = 12;
export const LINK_SECRET_BYTES = 16;
export const SID_BYTES = 16;
export const TOKEN_BYTES = 16;
export const BATCH_ID_BYTES = 16;

const b64url = (bytes: number) =>
  z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${base64UrlLength(bytes)}}$`));

export const roomIdSchema = b64url(ROOM_ID_BYTES);
export const linkSecretSchema = b64url(LINK_SECRET_BYTES);
export const sidSchema = b64url(SID_BYTES);
/** Reconnect token for a room slot, and the anonymous browser token for relay allowances. */
export const tokenSchema = b64url(TOKEN_BYTES);
export const batchIdSchema = b64url(BATCH_ID_BYTES);
