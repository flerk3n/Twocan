import type { PeerTransport, TransportHandlers } from "./types.ts";

/**
 * Lets several batches follow each other over one connection, each with a session of its own.
 *
 * Every session has its own keys, so each message has to reach the session it was sealed for. A
 * session that has ended may still have messages on their way, and the two channels are not
 * ordered relative to each other. So each side marks, on both channels, where its next batch
 * begins; whatever follows a mark belongs to that batch.
 *
 *   6 | batch u32 BE
 *
 * The first batch has no mark, so a connection that carries one batch looks as it always did. On
 * the control channel a mark is told apart by its length: sealed messages are longer.
 *
 * Both sides must support this; the caller finds out before using it.
 */

const MARK = 6;
const MARK_BYTES = 5;
/** Control messages kept for a batch this side has not opened yet: a greeting and the file list. */
const MAX_EARLY = 4096;

type Batch = { handlers?: TransportHandlers; early: Uint8Array[] };

export class BatchedTransport {
  private readonly batches = new Map<number, Batch>();
  /** The batch this side sends for. */
  private current = -1;
  /** The batch the other side sends for, on each channel. */
  private readonly arriving = { control: 0, data: 0 };
  private closed = false;

  constructor(private readonly link: PeerTransport) {}

  /** The transport for the next batch. Nothing more can be sent for the one before. */
  next(): PeerTransport {
    const { link } = this;
    const batch = ++this.current;
    if (batch > 0) {
      const mark = encodeMark(batch);
      link.sendControl(mark);
      link.sendData(mark);
    }
    const active = () => batch === this.current;
    return {
      sendControl: (m) => {
        if (active()) link.sendControl(m);
      },
      sendData: (m) => {
        if (active()) link.sendData(m);
      },
      get dataBufferedAmount() {
        return link.dataBufferedAmount;
      },
      get dataHighWater() {
        return link.dataHighWater;
      },
      connect: (handlers) => this.connect(batch, handlers),
      close: () => link.close(),
    };
  }

  private connect(batch: number, handlers: TransportHandlers): void {
    const entry = this.entry(batch);
    entry.handlers = handlers;
    if (batch === 0) {
      this.link.connect({
        onControl: (m) => this.onControl(m),
        onData: (m) => this.onData(m),
        onDataDrain: () => this.batches.get(this.current)?.handlers?.onDataDrain(),
        onClose: () => this.end(),
      });
    }
    for (const m of entry.early.splice(0)) handlers.onControl(m);
    if (this.closed) handlers.onClose();
  }

  private entry(batch: number): Batch {
    let entry = this.batches.get(batch);
    if (!entry) {
      entry = { early: [] };
      this.batches.set(batch, entry);
    }
    return entry;
  }

  private onControl(message: Uint8Array): void {
    if (this.closed) return;
    if (message.byteLength === MARK_BYTES) {
      this.onMark("control", message);
      return;
    }
    const entry = this.entry(this.arriving.control);
    if (entry.handlers) entry.handlers.onControl(message);
    else if (entry.early.length < MAX_EARLY) entry.early.push(message);
    else this.refuse();
  }

  private onData(message: Uint8Array): void {
    if (this.closed) return;
    if (message.byteLength === MARK_BYTES) {
      this.onMark("data", message);
      return;
    }
    // File data follows an accepted offer, so its session is always there.
    const handlers = this.batches.get(this.arriving.data)?.handlers;
    if (handlers) handlers.onData(message);
    else this.refuse();
  }

  private onMark(channel: "control" | "data", message: Uint8Array): void {
    const batch = this.arriving[channel] + 1;
    // At most one batch ahead: the other side cannot go on before this side has finished.
    if (decodeMark(message) !== batch || batch > this.current + 1) {
      this.refuse();
      return;
    }
    this.arriving[channel] = batch;
    const oldest = Math.min(this.arriving.control, this.arriving.data, this.current);
    for (const n of this.batches.keys()) if (n < oldest) this.batches.delete(n);
  }

  /** Only a broken or hostile peer gets here, and there is no way to continue from it. */
  private refuse(): void {
    this.link.close();
    this.end();
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    for (const { handlers } of [...this.batches.values()]) handlers?.onClose();
  }
}

function encodeMark(batch: number): Uint8Array {
  const out = new Uint8Array(MARK_BYTES);
  out[0] = MARK;
  new DataView(out.buffer).setUint32(1, batch);
  return out;
}

function decodeMark(message: Uint8Array): number | null {
  if (message[0] !== MARK) return null;
  return new DataView(message.buffer, message.byteOffset, message.byteLength).getUint32(1);
}
