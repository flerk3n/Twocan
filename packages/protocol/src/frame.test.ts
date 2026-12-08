import { describe, expect, it } from "vitest";
import { decodeFrame, encodeFrameHeader, FrameError } from "./frame.ts";
import { AEAD_TAG_SIZE, CHUNK_SIZE, FRAME_HEADER_SIZE, MAX_FRAME_SIZE } from "./limits.ts";

const frameOf = (header: Uint8Array, sealedLength: number) => {
  const f = new Uint8Array(header.length + sealedLength);
  f.set(header);
  return f;
};

describe("data frames", () => {
  it("encodes the documented big-endian layout", () => {
    const h = encodeFrameHeader({ fileIdx: 0x01020304, chunk: 0x0506070809 });
    expect([...h]).toEqual([1, 1, 1, 2, 3, 4, 0, 0, 0, 0x05, 0x06, 0x07, 0x08, 0x09]);
  });

  it("round-trips header fields and splits the sealed part", () => {
    const header = encodeFrameHeader({ fileIdx: 7, chunk: 123_456 });
    const decoded = decodeFrame(frameOf(header, 100));
    expect(decoded.fileIdx).toBe(7);
    expect(decoded.chunk).toBe(123_456);
    expect(decoded.header).toEqual(header);
    expect(decoded.sealed.byteLength).toBe(100);
  });

  it("fits a full chunk inside Chrome's 262,144-byte SCTP message limit", () => {
    expect(MAX_FRAME_SIZE).toBe(FRAME_HEADER_SIZE + CHUNK_SIZE + AEAD_TAG_SIZE);
    expect(MAX_FRAME_SIZE).toBeLessThanOrEqual(262_144);
  });

  it("rejects malformed frames", () => {
    const header = encodeFrameHeader({ fileIdx: 0, chunk: 0 });
    expect(() => decodeFrame(new Uint8Array(FRAME_HEADER_SIZE + AEAD_TAG_SIZE - 1))).toThrow(
      FrameError,
    );
    expect(() => decodeFrame(frameOf(header, MAX_FRAME_SIZE))).toThrow(FrameError);
    const badVersion = frameOf(header, AEAD_TAG_SIZE);
    badVersion[0] = 2;
    expect(() => decodeFrame(badVersion)).toThrow(/version/);
    const badType = frameOf(header, AEAD_TAG_SIZE);
    badType[1] = 9;
    expect(() => decodeFrame(badType)).toThrow(/type/);
    const hugeChunk = frameOf(header, AEAD_TAG_SIZE);
    hugeChunk.fill(0xff, 6, 14);
    expect(() => decodeFrame(hugeChunk)).toThrow(/range/);
  });

  it("refuses out-of-range header values", () => {
    expect(() => encodeFrameHeader({ fileIdx: -1, chunk: 0 })).toThrow(RangeError);
    expect(() => encodeFrameHeader({ fileIdx: 0, chunk: 2 ** 53 })).toThrow(RangeError);
  });
});
