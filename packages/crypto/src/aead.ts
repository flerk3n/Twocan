import { CHUNKS_PER_KEY_EPOCH, decodeFrame, encodeFrameHeader } from "@twocan/protocol";
import { asBufferSource, concat, utf8 } from "./bytes.ts";
import { deriveDataKey } from "./keys.ts";

/**
 * AES-256-GCM with counter nonces: 4 zero bytes ‖ 64-bit big-endian counter.
 * Each key is used in one direction only, so a counter never repeats under a key.
 */

const NONCE_BYTES = 12;
const COUNTER_BYTES = 8;

export class AeadError extends Error {
  override readonly name = "AeadError";
}

function nonce(counter: number): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(counter) || counter < 0) throw new RangeError("counter out of range");
  const n = new Uint8Array(NONCE_BYTES);
  new DataView(n.buffer).setBigUint64(4, BigInt(counter));
  return n;
}

async function encrypt(key: CryptoKey, counter: number, plaintext: Uint8Array, aad: Uint8Array) {
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce(counter), additionalData: asBufferSource(aad) },
    key,
    asBufferSource(plaintext),
  );
  return new Uint8Array(ct);
}

async function decrypt(key: CryptoKey, counter: number, sealed: Uint8Array, aad: Uint8Array) {
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce(counter), additionalData: asBufferSource(aad) },
      key,
      asBufferSource(sealed),
    );
    return new Uint8Array(pt);
  } catch (cause) {
    throw new AeadError("authentication failed", { cause });
  }
}

/**
 * Sealed messages for signaling and control: `counter (u64 BE) ‖ ciphertext ‖ tag`.
 * The opener accepts only the exact next counter, rejecting replay, reordering and gaps. With
 * `gaps`, it accepts any later counter: for signaling, where a message can be lost with its socket
 * and the next attempt replaces it. Replay and reordering are still rejected.
 * Operations are serialized so counters match call order even with async WebCrypto.
 */
export class MessageCipher {
  private sendCounter = 0;
  private recvCounter = 0;
  private sendQueue: Promise<unknown> = Promise.resolve();
  private recvQueue: Promise<unknown> = Promise.resolve();
  private readonly aad: Uint8Array;

  constructor(
    private readonly sendKey: CryptoKey,
    private readonly recvKey: CryptoKey,
    /** Binds messages to their channel, e.g. "sig" or "ctrl". */
    channel: string,
    private readonly options: { gaps?: boolean } = {},
  ) {
    this.aad = utf8(`twocan/v1/${channel}`);
  }

  seal(plaintext: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
    const run = this.sendQueue.then(async () => {
      const counter = this.sendCounter++;
      const prefix = new Uint8Array(COUNTER_BYTES);
      new DataView(prefix.buffer).setBigUint64(0, BigInt(counter));
      return concat(
        prefix,
        await encrypt(this.sendKey, counter, plaintext, concat(this.aad, prefix)),
      );
    });
    this.sendQueue = run.catch(() => {});
    return run;
  }

  open(message: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
    const run = this.recvQueue.then(async () => {
      if (message.length < COUNTER_BYTES + 16) throw new AeadError("message too short");
      const prefix = message.subarray(0, COUNTER_BYTES);
      const counter = new DataView(prefix.buffer, prefix.byteOffset, COUNTER_BYTES).getBigUint64(0);
      const next = BigInt(this.recvCounter);
      const late = this.options.gaps && counter > next && counter < BigInt(Number.MAX_SAFE_INTEGER);
      if (counter !== next && !late) throw new AeadError("unexpected message counter");
      const pt = await decrypt(
        this.recvKey,
        Number(counter),
        message.subarray(COUNTER_BYTES),
        concat(this.aad, prefix),
      );
      this.recvCounter = Number(counter) + 1;
      return pt;
    });
    this.recvQueue = run.catch(() => {});
    return run;
  }
}

export type ChunkPosition = { fileIdx: number; attempt: number; chunk: number };

/** Caches the current data key; files are sent sequentially, so one key is live at a time. */
class DataKeys {
  private cached?: { id: string; key: Promise<CryptoKey> };

  constructor(private readonly base: Uint8Array) {}

  get({ fileIdx, attempt, chunk }: ChunkPosition): Promise<CryptoKey> {
    const epoch = Math.floor(chunk / CHUNKS_PER_KEY_EPOCH);
    const id = `${fileIdx}/${attempt}/${epoch}`;
    if (this.cached?.id !== id)
      this.cached = { id, key: deriveDataKey(this.base, fileIdx, attempt, epoch) };
    return this.cached.key;
  }
}

/**
 * Data frames. The key depends on file, resume attempt and epoch (2^20 chunks), and the
 * nonce is the chunk index, so no (key, nonce) pair is ever reused, even when a resume re-sends
 * a chunk. The frame header is the additional data.
 */
export class DataSealer {
  private readonly keys: DataKeys;

  constructor(base: Uint8Array) {
    this.keys = new DataKeys(base);
  }

  async seal(position: ChunkPosition, plaintext: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
    const header = encodeFrameHeader(position);
    const sealed = await encrypt(await this.keys.get(position), position.chunk, plaintext, header);
    return concat(header, sealed);
  }
}

export class DataOpener {
  private readonly keys: DataKeys;

  constructor(base: Uint8Array) {
    this.keys = new DataKeys(base);
  }

  /** Opens a frame, which must be exactly at `expected`. Throws `AeadError` otherwise. */
  async open(frame: Uint8Array, expected: ChunkPosition): Promise<Uint8Array<ArrayBuffer>> {
    let decoded: ReturnType<typeof decodeFrame>;
    try {
      decoded = decodeFrame(frame);
    } catch (cause) {
      throw new AeadError("malformed frame", { cause });
    }
    if (decoded.fileIdx !== expected.fileIdx || decoded.chunk !== expected.chunk) {
      throw new AeadError("unexpected frame position");
    }
    return decrypt(await this.keys.get(expected), expected.chunk, decoded.sealed, decoded.header);
  }
}
