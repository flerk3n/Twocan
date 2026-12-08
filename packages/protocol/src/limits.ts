/** Shared sizes and limits. Changing one of these may need a protocol version bump. */

const KiB = 1024;
const MiB = 1024 * KiB;

/** Plaintext bytes per data frame (D-040, D-057). */
export const CHUNK_SIZE = 64 * KiB;

/** Data frame header: version, type, file index, chunk index (docs/ARCHITECTURE.md §7). */
export const FRAME_HEADER_SIZE = 14;

/** AES-GCM authentication tag. */
export const AEAD_TAG_SIZE = 16;

/** Largest data frame on the wire. Must stay below Chrome's SCTP maxMessageSize (262,144). */
export const MAX_FRAME_SIZE = FRAME_HEADER_SIZE + CHUNK_SIZE + AEAD_TAG_SIZE;

/** Chunks encrypted under one derived key before rotating (D-065). 2^20 × 64 KiB = 64 GiB. */
export const CHUNKS_PER_KEY_EPOCH = 2 ** 20;

/** Receiver credit window: bytes the sender may have in flight beyond what is written (D-015). */
export const CREDIT_WINDOW_BYTES = 16 * MiB;

/** Largest decrypted control message, so a manifest page always fits one SCTP message. */
export const MAX_CONTROL_MESSAGE_BYTES = 192 * KiB;

/** Largest JSON text frame accepted by the signal server. */
export const MAX_SIGNAL_MESSAGE_BYTES = 64 * KiB;

/** Largest opaque `signal` payload (base64url characters) inside a signal message. */
export const MAX_SIGNAL_PAYLOAD_CHARS = 48 * KiB;

/** Largest number of files described in one manifest page. */
export const MAX_MANIFEST_PAGE_FILES = 1000;

/** Largest number of files in one batch. */
export const MAX_BATCH_FILES = 1_000_000;

/** Largest file path in a manifest, in UTF-16 code units. */
export const MAX_PATH_LENGTH = 4096;

/** Largest nameplate the signal server hands out. */
export const MAX_NAMEPLATE = 99_999;

/** Relayed transfers may carry at most this many bytes (D-045). Decimal, as users see it. */
export const RELAY_MAX_TRANSFER_BYTES = 5_000_000_000;

/** How long peers try to reconnect and resume after a drop (XFR-7). */
export const RESUME_WINDOW_MS = 120_000;
