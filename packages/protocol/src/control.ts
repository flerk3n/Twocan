import { z } from "zod";
import { ERROR_CODES } from "./errors.ts";
import { batchIdSchema } from "./ids.ts";
import { CHUNK_SIZE, MAX_BATCH_FILES, MAX_MANIFEST_PAGE_FILES, MAX_PATH_LENGTH } from "./limits.ts";

/** Peer control channel messages, validated after decryption (docs/ARCHITECTURE.md §7). */

const fileIdx = z
  .int()
  .min(0)
  .max(MAX_BATCH_FILES - 1);
const byteCount = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const msg = <T extends string, S extends z.ZodRawShape>(t: T, shape: S) =>
  z.strictObject({ t: z.literal(t), ...shape });

export const manifestFileSchema = z.strictObject({
  idx: fileIdx,
  /** Sender-side relative path with `/` separators. The receiver sanitizes it before use. */
  path: z.string().min(1).max(MAX_PATH_LENGTH),
  size: byteCount,
  mime: z.string().max(255),
  lastModified: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type ManifestFile = z.infer<typeof manifestFileSchema>;

export const capsSchema = z.strictObject({
  folders: z.boolean(),
  /** Receiver only: where files will be written. */
  sink: z.enum(["file", "directory", "opfs", "memory"]).optional(),
  maxChunk: z.int().min(1024).max(CHUNK_SIZE),
});

export const controlMessageSchema = z.discriminatedUnion("t", [
  msg("hello", { versions: z.array(z.int().min(1)).min(1).max(16), caps: capsSchema }),
  msg("manifest", {
    batchId: batchIdSchema,
    part: z.int().min(0),
    parts: z.int().min(1),
    totalFiles: z.int().min(0).max(MAX_BATCH_FILES),
    totalBytes: byteCount,
    files: z.array(manifestFileSchema).max(MAX_MANIFEST_PAGE_FILES),
  }),
  msg("accept", {
    batchId: batchIdSchema,
    files: z.union([z.literal("all"), z.array(fileIdx).min(1).max(MAX_MANIFEST_PAGE_FILES)]),
  }),
  msg("decline", { batchId: batchIdSchema }),
  msg("file-start", { idx: fileIdx, offset: byteCount, attempt: z.int().min(0).max(1000) }),
  /** Bytes the receiver consumed (written or discarded); returns flow-control credit. */
  msg("credit", {
    bytes: z
      .int()
      .min(1)
      .max(1 << 30),
  }),
  /** Bytes of a file durably handed to the sink; drives sender progress and resume. */
  msg("ack", { idx: fileIdx, written: byteCount }),
  msg("file-end", { idx: fileIdx, size: byteCount, blake3: z.string().regex(/^[0-9a-f]{64}$/) }),
  msg("file-result", { idx: fileIdx, ok: z.boolean(), code: z.enum(ERROR_CODES).optional() }),
  msg("pause", {}),
  msg("resume", {}),
  msg("cancel", {
    scope: z.enum(["file", "batch"]),
    idx: fileIdx.optional(),
    code: z.enum(ERROR_CODES).optional(),
  }),
  msg("resume-from", { idx: fileIdx, offset: byteCount }),
  msg("error", { code: z.enum(ERROR_CODES) }),
  msg("bye", {}),
]);
export type ControlMessage = z.infer<typeof controlMessageSchema>;
export type ControlMessageOf<T extends ControlMessage["t"]> = Extract<ControlMessage, { t: T }>;
