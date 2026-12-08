import {
  CHUNK_SIZE,
  type ControlMessage,
  type ErrorCode,
  isErrorCode,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  TwocanError,
} from "@twocan/protocol";

/** Send-side backpressure watermarks for the data channel (D-015). */
export const DATA_HIGH_WATER = 8 * 1024 * 1024;
export const DATA_LOW_WATER = 1024 * 1024;

/** The receiver returns credit in batches of at least this many bytes, or at file end. */
export const CREDIT_BATCH_BYTES = 1024 * 1024;

export const SUPPORTED_VERSIONS: readonly number[] = Array.from(
  { length: PROTOCOL_VERSION - MIN_PROTOCOL_VERSION + 1 },
  (_, i) => PROTOCOL_VERSION - i,
);

/** Highest protocol version both sides support. */
export function negotiateVersion(peer: readonly number[]): number {
  const v = SUPPORTED_VERSIONS.find((x) => peer.includes(x));
  if (v === undefined) throw new TwocanError("E_PROTOCOL_VERSION");
  return v;
}

/** Chunks in a file. An empty file is sent as one empty chunk, so every file is in the data stream. */
export function chunkCount(size: number): number {
  return Math.max(1, Math.ceil(size / CHUNK_SIZE));
}

/** Exact plaintext length of chunk `chunk` in a file of `size` bytes. */
export function chunkLength(size: number, chunk: number): number {
  return Math.min(CHUNK_SIZE, size - chunk * CHUNK_SIZE);
}

export function toTwocanError(error: unknown, fallback: ErrorCode = "E_INTERNAL"): TwocanError {
  if (error instanceof TwocanError) return error;
  return new TwocanError(fallback, error instanceof Error ? error.message : String(error), {
    cause: error,
  });
}

/** Maps storage exceptions to user-facing codes (RCV-8). */
export function writeErrorCode(error: unknown): ErrorCode {
  if (error instanceof TwocanError) return error.code;
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "QuotaExceededError") return "E_DISK_FULL";
  if (name === "NotAllowedError" || name === "SecurityError") return "E_PERMISSION_DENIED";
  return "E_WRITE_FAILED";
}

export type ControlOf<T extends ControlMessage["t"]> = Extract<ControlMessage, { t: T }>;

export function peerErrorCode(code: unknown): ErrorCode {
  return isErrorCode(code) ? code : "E_INTERNAL";
}
