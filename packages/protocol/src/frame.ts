import { AEAD_TAG_SIZE, FRAME_HEADER_SIZE, MAX_FRAME_SIZE } from "./limits.ts";

/**
 * Data frame layout (docs/ARCHITECTURE.md §7):
 *   ver u8 | type u8 | fileIdx u32 BE | chunk u64 BE | ciphertext ‖ tag
 * The 14-byte header is the AEAD additional data.
 */
export const FRAME_VERSION = 1;
export const FRAME_TYPE_CHUNK = 1;

export type FrameHeader = { fileIdx: number; chunk: number };

export function encodeFrameHeader({ fileIdx, chunk }: FrameHeader): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(fileIdx) || fileIdx < 0 || fileIdx > 0xffff_ffff) {
    throw new RangeError("fileIdx out of range");
  }
  if (!Number.isSafeInteger(chunk) || chunk < 0) throw new RangeError("chunk out of range");
  const header = new Uint8Array(FRAME_HEADER_SIZE);
  const view = new DataView(header.buffer);
  view.setUint8(0, FRAME_VERSION);
  view.setUint8(1, FRAME_TYPE_CHUNK);
  view.setUint32(2, fileIdx);
  view.setBigUint64(6, BigInt(chunk));
  return header;
}

export type DecodedFrame = FrameHeader & {
  /** The 14 header bytes, used as AEAD additional data. */
  header: Uint8Array;
  /** Ciphertext followed by the 16-byte tag. */
  sealed: Uint8Array;
};

export class FrameError extends Error {
  override readonly name = "FrameError";
}

export function decodeFrame(frame: Uint8Array): DecodedFrame {
  if (frame.byteLength < FRAME_HEADER_SIZE + AEAD_TAG_SIZE) throw new FrameError("frame too short");
  if (frame.byteLength > MAX_FRAME_SIZE) throw new FrameError("frame too long");
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  if (view.getUint8(0) !== FRAME_VERSION) throw new FrameError("unknown frame version");
  if (view.getUint8(1) !== FRAME_TYPE_CHUNK) throw new FrameError("unknown frame type");
  const chunk = view.getBigUint64(6);
  if (chunk > BigInt(Number.MAX_SAFE_INTEGER)) throw new FrameError("chunk index out of range");
  return {
    fileIdx: view.getUint32(2),
    chunk: Number(chunk),
    header: frame.subarray(0, FRAME_HEADER_SIZE),
    sealed: frame.subarray(FRAME_HEADER_SIZE),
  };
}
