import { CPACE_AD, channelId, cpaceStart, deriveSessionSecrets, utf8 } from "@twocan/crypto";
import { DATA_LOW_WATER } from "./common.ts";
import type {
  FileSink,
  FileSource,
  IncomingFile,
  PeerTransport,
  SendFile,
  SinkFactory,
  TransportHandlers,
} from "./types.ts";

/** Test-only helpers: an in-memory transport with fault injection, and in-memory files. */

export type Faults = {
  /** Flip one bit in the n-th data frame (0-based) sent by the sender. */
  corruptDataFrame?: number;
  /** Flip one bit in the n-th control message sent by the sender. */
  corruptControl?: number;
  /** Close the connection after this many data bytes have been delivered. */
  closeAfterDataBytes?: number;
  /** Deliver control messages this many macrotasks late, to reorder them against data. */
  controlLag?: number;
  /** Each data frame takes this many extra macrotasks, like a slow connection. */
  dataLag?: number;
};

const tick = () => new Promise<void>((r) => setImmediate(r));

class Endpoint implements PeerTransport {
  handlers?: TransportHandlers;
  /** Like a real channel, messages that arrive before `connect` wait for the handler. */
  private early: (() => void)[] = [];
  peer!: Endpoint;
  dataBufferedAmount = 0;
  closed = false;
  dataFramesSent = 0;
  controlSent = 0;
  deliveredDataBytes = 0;
  peakBuffered = 0;
  private dataQueue: Uint8Array[] = [];
  private pumping = false;

  constructor(
    private readonly faults: Faults,
    private readonly isSender: boolean,
  ) {}

  connect(handlers: TransportHandlers): void {
    this.handlers = handlers;
    for (const deliver of this.early.splice(0)) deliver();
  }

  /** Delivers to this endpoint's handler now, or once it connects. */
  deliver(fn: (h: TransportHandlers) => void): void {
    if (this.handlers) fn(this.handlers);
    else this.early.push(() => fn(this.handlers as TransportHandlers));
  }

  sendControl(message: Uint8Array): void {
    if (this.closed) return;
    const copy = new Uint8Array(message);
    if (this.isSender && this.faults.corruptControl === this.controlSent) flip(copy);
    this.controlSent++;
    const lag = this.faults.controlLag ?? 0;
    void (async () => {
      for (let i = 0; i <= lag; i++) await tick();
      if (!this.closed) this.peer.deliver((h) => h.onControl(copy));
    })();
  }

  sendData(frame: Uint8Array): void {
    if (this.closed) return;
    const copy = new Uint8Array(frame);
    if (this.isSender && this.faults.corruptDataFrame === this.dataFramesSent) flip(copy);
    this.dataFramesSent++;
    this.dataQueue.push(copy);
    this.dataBufferedAmount += copy.byteLength;
    this.peakBuffered = Math.max(this.peakBuffered, this.dataBufferedAmount);
    if (!this.pumping) void this.pump();
  }

  private async pump(): Promise<void> {
    this.pumping = true;
    while (this.dataQueue.length > 0 && !this.closed) {
      for (let i = 0; i <= (this.faults.dataLag ?? 0); i++) await tick();
      if (this.closed) break;
      const frame = this.dataQueue.shift() as Uint8Array;
      this.dataBufferedAmount -= frame.byteLength;
      this.deliveredDataBytes += frame.byteLength;
      this.peer.deliver((h) => h.onData(frame));
      if (this.dataBufferedAmount <= DATA_LOW_WATER) this.handlers?.onDataDrain();
      const limit = this.faults.closeAfterDataBytes;
      if (limit !== undefined && this.deliveredDataBytes >= limit) this.drop();
    }
    this.pumping = false;
  }

  /** Simulates the connection dying: both sides see `onClose`. */
  drop(): void {
    if (this.closed) return;
    this.closed = true;
    this.peer.closed = true;
    queueMicrotask(() => {
      this.handlers?.onClose();
      this.peer.handlers?.onClose();
    });
  }

  close(): void {
    this.closed = true;
  }
}

function flip(bytes: Uint8Array): void {
  const i = bytes.length - 1;
  bytes[i] = (bytes[i] as number) ^ 0x01;
}

export function memoryTransportPair(faults: Faults = {}) {
  const sender = new Endpoint(faults, true);
  const receiver = new Endpoint(faults, false);
  sender.peer = receiver;
  receiver.peer = sender;
  return { sender, receiver };
}

/** Runs CPace and the key schedule for both roles, as the real handshake will. */
export async function sessionSecrets() {
  const ci = channelId(new Uint8Array(12).fill(1));
  const sid = new Uint8Array(16).fill(2);
  const password = utf8("test-password");
  const s = cpaceStart({
    role: "initiator",
    prs: password,
    ci,
    sid,
    ad: CPACE_AD.sender,
    peerAd: CPACE_AD.receiver,
  });
  const r = cpaceStart({
    role: "responder",
    prs: password,
    ci,
    sid,
    ad: CPACE_AD.receiver,
    peerAd: CPACE_AD.sender,
  });
  const [sender, receiver] = await Promise.all([
    deriveSessionSecrets(s.finish(r.message), ci, sid),
    deriveSessionSecrets(r.finish(s.message), ci, sid),
  ]);
  return { sender, receiver };
}

/** Deterministic pseudo-random bytes for any range, without storing the file. */
export function syntheticSource(seed: number, options: { failAtOffset?: number } = {}): FileSource {
  return {
    async read(offset, length) {
      if (options.failAtOffset !== undefined && offset + length > options.failAtOffset) {
        throw new DOMException("The file changed", "NotReadableError");
      }
      return syntheticBytes(seed, offset, length);
    },
  };
}

export function syntheticBytes(seed: number, offset: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    // Cheap integer hash of (seed, position); good enough to catch misplaced bytes.
    let x = (Math.imul(offset + i, 0x9e3779b1) ^ Math.imul(seed + 1, 0x85ebca77)) >>> 0;
    x ^= x >>> 15;
    out[i] = Math.imul(x, 0x2c1b3c6d) >>> 24;
  }
  return out;
}

export function bytesSource(data: Uint8Array): FileSource {
  return { read: async (offset, length) => data.slice(offset, offset + length) };
}

export function sendFile(path: string, data: Uint8Array): SendFile {
  return {
    path,
    size: data.length,
    mime: "application/octet-stream",
    lastModified: 0,
    source: bytesSource(data),
  };
}

export type SinkLog = {
  committed: Map<string, Uint8Array>;
  aborted: string[];
  /** Highest number of bytes held by sinks that were not yet committed or aborted. */
  open: number;
};

/** Collects file contents in memory, keyed by joined path. */
export function memorySinks(
  options: {
    failWriteFor?: (file: IncomingFile) => Error | undefined;
    writeDelay?: number;
    keep?: boolean;
  } = {},
): SinkFactory & { log: SinkLog } {
  const log: SinkLog = { committed: new Map(), aborted: [], open: 0 };
  return {
    log,
    async open(file) {
      const key = file.segments.join("/");
      const parts: Uint8Array[] = [];
      const sink: FileSink = {
        async write(chunk) {
          for (let i = 0; i < (options.writeDelay ?? 0); i++) await tick();
          const err = options.failWriteFor?.(file);
          if (err) throw err;
          if (options.keep !== false) parts.push(new Uint8Array(chunk));
        },
        async commit() {
          const total = parts.reduce((n, p) => n + p.length, 0);
          const out = new Uint8Array(total);
          let o = 0;
          for (const p of parts) {
            out.set(p, o);
            o += p.length;
          }
          log.committed.set(key, out);
        },
        async abort() {
          log.aborted.push(key);
        },
      };
      return sink;
    },
  };
}
