import { DATA_HIGH_WATER } from "./common.ts";
import type { PeerTransport, TransportHandlers } from "./types.ts";

/**
 * Keeps a session alive while the connections under it come and go.
 *
 * The session above sees one transport that never breaks: each message arrives exactly once and
 * in order. Underneath, both sides count what they have received and keep what the other side has
 * not confirmed. After a drop they tell each other their counts over a new connection, and each
 * sends the rest again. Nothing is encrypted twice and no file is read twice.
 *
 * What has to be kept is small: flow control limits unconfirmed file data to the credit window.
 *
 * Counts travel on the data channel, in either direction, next to the file data:
 *
 *   4 | control u48 BE | data u48 BE     received so far, on an open connection
 *   5 | control u48 BE | data u48 BE     the same, first thing on a new connection
 *
 * Both sides must support this; the caller finds out before using it.
 */

const COUNTS = 4;
const HELLO = 5;
const COUNTS_BYTES = 13;
/** Data frames between confirmations. Control messages are few and confirmed one by one. */
const CONFIRM_EVERY = 16;

/** Messages in one direction on one channel, numbered from the start of the session. */
class Outbox {
  private readonly kept = new Map<number, Uint8Array>();
  private confirmed = 0;
  private total = 0;
  /** Next message to put on the current connection. */
  private next = 0;

  add(message: Uint8Array): void {
    this.kept.set(this.total++, message);
  }

  take(): Uint8Array | undefined {
    const message = this.kept.get(this.next);
    if (message) this.next++;
    return message;
  }

  get waiting(): boolean {
    return this.next < this.total;
  }

  get empty(): boolean {
    return this.confirmed === this.total;
  }

  /** False if the count cannot be true. */
  confirm(count: number): boolean {
    if (count < this.confirmed || count > this.total) return false;
    for (; this.confirmed < count; this.confirmed++) this.kept.delete(this.confirmed);
    this.next = Math.max(this.next, count);
    return true;
  }

  rewind(): void {
    this.next = this.confirmed;
  }
}

export class ResumableTransport implements PeerTransport {
  /** The connection broke. Without a handler, that ends the session. */
  onDown?: () => void;
  private handlers?: TransportHandlers;
  private link: PeerTransport | null = null;
  /** The other side's counts are known, so messages may go out on this connection. */
  private open = false;
  private fresh = false;
  private readonly control = new Outbox();
  private readonly data = new Outbox();
  private controlReceived = 0;
  private dataReceived = 0;
  private flushed?: () => void;

  /** Uses `link` from now on. The first one starts at once; later ones compare counts first. */
  attach(link: PeerTransport, resumed: boolean): void {
    this.link = link;
    this.fresh = !resumed;
    this.open = false;
    if (this.handlers) this.begin(link);
  }

  /** Stops using the current connection. Messages wait for the next one. */
  detach(): void {
    this.link = null;
    this.open = false;
  }

  connect(handlers: TransportHandlers): void {
    this.handlers = handlers;
    if (this.link) this.begin(this.link);
  }

  sendControl(message: Uint8Array): void {
    this.control.add(message);
    this.pump();
  }

  sendData(frame: Uint8Array): void {
    this.data.add(frame);
    this.pump();
  }

  get dataBufferedAmount(): number {
    const { link } = this;
    // Reads as full, so the session stops producing until `onDataDrain`.
    if (!link || !this.open) return DATA_HIGH_WATER;
    const full = link.dataHighWater ?? DATA_HIGH_WATER;
    return this.data.waiting ? Math.max(full, link.dataBufferedAmount) : link.dataBufferedAmount;
  }

  get dataHighWater(): number | undefined {
    return this.open ? this.link?.dataHighWater : undefined;
  }

  /** Resolves once the other side has every control message, the last `bye` included. */
  delivered(): Promise<void> {
    if (this.control.empty) return Promise.resolve();
    return new Promise((resolve) => {
      this.flushed = resolve;
    });
  }

  close(): void {
    const { link } = this;
    this.detach();
    link?.close();
  }

  private begin(link: PeerTransport): void {
    // A connection that was replaced may still deliver; everything on it is sent again anyway.
    const current = () => this.link === link;
    // Goes first: what `connect` hands over at once can already open this side for sending.
    if (!this.fresh) this.report(link, HELLO);
    link.connect({
      onControl: (m) => {
        if (!current()) return;
        this.controlReceived++;
        this.report(link, COUNTS);
        this.handlers?.onControl(m);
      },
      onData: (m) => {
        if (!current()) return;
        if (m[0] === COUNTS || m[0] === HELLO) {
          this.onCounts(m);
          return;
        }
        if (++this.dataReceived % CONFIRM_EVERY === 0) this.report(link, COUNTS);
        this.handlers?.onData(m);
      },
      onDataDrain: () => {
        if (!current()) return;
        this.pump();
        this.handlers?.onDataDrain();
      },
      onClose: () => {
        if (!current()) return;
        this.detach();
        if (this.onDown) this.onDown();
        else this.handlers?.onClose();
      },
    });
    if (!current() || !this.fresh) return;
    this.open = true;
    this.pump();
  }

  private report(link: PeerTransport, kind: number): void {
    const out = new Uint8Array(COUNTS_BYTES);
    const view = new DataView(out.buffer);
    view.setUint8(0, kind);
    writeCount(view, 1, this.controlReceived);
    writeCount(view, 7, this.dataReceived);
    link.sendData(out);
  }

  private onCounts(message: Uint8Array): void {
    const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
    const valid =
      message.byteLength === COUNTS_BYTES &&
      (message[0] === HELLO) !== (this.open || this.fresh) &&
      this.control.confirm(readCount(view, 1)) &&
      this.data.confirm(readCount(view, 7));
    if (!valid) {
      // Only a broken or hostile peer gets here, and there is no way to continue from it.
      this.close();
      this.handlers?.onClose();
      return;
    }
    if (this.control.empty) this.flushed?.();
    if (message[0] !== HELLO) return;
    this.control.rewind();
    this.data.rewind();
    this.open = true;
    this.pump();
    this.handlers?.onDataDrain();
  }

  private pump(): void {
    while (this.link && this.open) {
      const message = this.control.take();
      if (!message) break;
      this.link.sendControl(message);
    }
    while (this.link && this.open) {
      if (this.link.dataBufferedAmount >= (this.link.dataHighWater ?? DATA_HIGH_WATER)) return;
      const frame = this.data.take();
      if (!frame) return;
      this.link.sendData(frame);
    }
  }
}

function writeCount(view: DataView, at: number, value: number): void {
  view.setUint16(at, Math.floor(value / 2 ** 32));
  view.setUint32(at + 2, value >>> 0);
}

function readCount(view: DataView, at: number): number {
  return view.getUint16(at) * 2 ** 32 + view.getUint32(at + 2);
}
