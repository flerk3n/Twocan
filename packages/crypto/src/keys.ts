import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { asBufferSource, concat, constantTimeEqual, lvCat, utf8 } from "./bytes.ts";
import type { CpaceResult } from "./cpace.ts";

/**
 * Key schedule. Every key is HKDF-SHA-256 over the CPace ISK,
 * salted with a hash of the channel id, session id and CPace transcript.
 */

export type Role = "sender" | "receiver";
export type Direction = "s2r" | "r2s";

const LABEL_PREFIX = "twocan/v1/";

export const CPACE_AD: Record<Role, Uint8Array> = {
  sender: utf8("sender"),
  receiver: utf8("receiver"),
};

/** CPace channel identifier for a room. */
export function channelId(roomId: Uint8Array): Uint8Array {
  return lvCat(utf8("twocan/cpace/v1"), roomId);
}

export type SessionSecrets = {
  /** Hash bound into every derived key and confirmation tag. */
  transcriptHash: Uint8Array;
  confirm: Record<Role, Uint8Array>;
  /** AES-256-GCM keys for sealed signaling payloads (SDP, ICE). */
  sig: Record<Direction, CryptoKey>;
  /** AES-256-GCM keys for control channel messages. */
  ctrl: Record<Direction, CryptoKey>;
  /** Base secrets from which per-file data keys are derived. */
  data: Record<Direction, Uint8Array>;
  /** Bytes for the short authentication string. */
  sas: Uint8Array;
  /** Base secret for the keys of later batches on the same connection. */
  batches: Uint8Array;
};

/** The keys one batch of files uses. */
export type BatchSecrets = Pick<SessionSecrets, "ctrl" | "data">;

function derive(isk: Uint8Array, salt: Uint8Array, label: string, length = 32): Uint8Array {
  return hkdf(sha256, isk, salt, utf8(LABEL_PREFIX + label), length);
}

export function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", asBufferSource(raw), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function deriveSessionSecrets(
  cpace: CpaceResult,
  ci: Uint8Array,
  sid: Uint8Array,
): Promise<SessionSecrets> {
  const transcriptHash = sha512(
    concat(lvCat(utf8(`${LABEL_PREFIX}transcript`), ci, sid), cpace.transcript),
  );
  const d = (label: string, length?: number) => derive(cpace.isk, transcriptHash, label, length);
  const [sigS2r, sigR2s, ctrlS2r, ctrlR2s] = await Promise.all(
    ["sig/s2r", "sig/r2s", "ctrl/s2r", "ctrl/r2s"].map((l) => importAesKey(d(l))),
  );
  return {
    transcriptHash,
    confirm: { sender: d("confirm/s"), receiver: d("confirm/r") },
    sig: { s2r: sigS2r as CryptoKey, r2s: sigR2s as CryptoKey },
    ctrl: { s2r: ctrlS2r as CryptoKey, r2s: ctrlR2s as CryptoKey },
    data: { s2r: d("data/s2r"), r2s: d("data/r2s") },
    sas: d("sas", 4),
    batches: d("batches"),
  };
}

/**
 * Keys for batch `batch` of a session. Every batch counts its messages and files from zero, so
 * each needs keys of its own: with the same ones, nonces would repeat. Batch 0 uses the session's.
 */
export async function deriveBatchSecrets(
  session: SessionSecrets,
  batch: number,
): Promise<BatchSecrets> {
  if (batch === 0) return { ctrl: session.ctrl, data: session.data };
  const d = (label: string) =>
    hkdf(
      sha256,
      session.batches,
      new Uint8Array(0),
      concat(utf8(`${LABEL_PREFIX}batch/${label}`), u32(batch)),
      32,
    );
  const [s2r, r2s] = await Promise.all([importAesKey(d("ctrl/s2r")), importAesKey(d("ctrl/r2s"))]);
  return { ctrl: { s2r, r2s }, data: { s2r: d("data/s2r"), r2s: d("data/r2s") } };
}

/** Direction this role sends in. */
export const sendDirection = (role: Role): Direction => (role === "sender" ? "s2r" : "r2s");
/** Direction this role receives in. */
export const recvDirection = (role: Role): Direction => (role === "sender" ? "r2s" : "s2r");

/** Key confirmation tag proving `role` derived the same keys. */
export function confirmationTag(secrets: SessionSecrets, role: Role): Uint8Array {
  return hmac(
    sha256,
    secrets.confirm[role],
    concat(utf8(`${LABEL_PREFIX}confirm/${role}`), secrets.transcriptHash),
  );
}

export function verifyConfirmation(
  secrets: SessionSecrets,
  peerRole: Role,
  tag: Uint8Array,
): boolean {
  return constantTimeEqual(confirmationTag(secrets, peerRole), tag);
}

/** Per-file, per-attempt, per-epoch data key. */
export function deriveDataKey(
  base: Uint8Array,
  fileIdx: number,
  attempt: number,
  epoch: number,
): Promise<CryptoKey> {
  const info = concat(utf8(`${LABEL_PREFIX}data/file`), u32(fileIdx), u32(attempt), u32(epoch));
  return importAesKey(hkdf(sha256, base, new Uint8Array(0), info, 32));
}

function u32(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff_ffff) throw new RangeError("u32 out of range");
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}
