import { CREDIT_WINDOW_BYTES } from "@twocan/protocol";
import type { PeerTransport, TransportHandlers } from "./types.ts";

/**
 * Spreads the data stream over several connections ("lanes") and puts it back in order.
 *
 * One connection is one flow to every network in between, and many networks (and relays) hold a
 * single flow to a fraction of what the line can do. Several flows side by side add up.
 *
 * The primary connection carries control messages and is lane 0; losing it ends the session, as
 * before. Extra lanes are optional at every moment: they join while data is already moving, and
 * when one dies its undelivered frames go out again on the others.
 *
 * Until the first extra lane joins, frames travel exactly as they do without this class, so a
 * peer that knows nothing about lanes is unaffected. After that every frame is wrapped:
 *
 *   sender → receiver    2 | seq u48 BE | frame
 *   receiver → sender    3 | count u48 BE      frames received on this lane so far
 *
 * `seq` numbers all frames of the session, including those sent before the first lane joined.
 * It is not secret and not trusted: the frame inside is still authenticated by the engine, which
 * rejects anything out of order.
 */

const STRIPED = 2;
const LANE_ACK = 3;
const PREFIX_BYTES = 7;

/** Bytes a lane may queue in the browser. Small, so a slow lane never hoards frames. */
export const LANE_HIGH_WATER = 256 * 1024;
export const LANE_LOW_WATER = 128 * 1024;
/** Frames waiting for whichever lane frees up first. */
const SHARED_QUEUE_BYTES = 512 * 1024;
/** The receiver confirms every this many frames, which bounds what is sent twice after a loss. */
const ACK_EVERY = 16;
/** An honest sender never has more than the credit window in flight. */
const MAX_REORDER_BYTES = 2 * CREDIT_WINDOW_BYTES;

/** One extra connection to the peer: a reliable, ordered message channel that is already open. */
export interface LaneLink {
  send(message: Uint8Array): void;
  readonly bufferedAmount: number;
  connect(handlers: {
    onMessage(message: Uint8Array): void;
    /** `bufferedAmount` fell to `LANE_LOW_WATER`. */
    onDrain(): void;
    onClose(): void;
  }): void;
  close(): void;
}

type Outgoing = { seq: number; message: Uint8Array };

type Lane = {
  link: LaneLink;
  /** Sent on this lane, not confirmed yet. Oldest first. */
  unconfirmed: Outgoing[];
  confirmed: number;
  received: number;
};

function wrap(kind: number, value: number, body?: Uint8Array): Uint8Array {
  const out = new Uint8Array(PREFIX_BYTES + (body?.byteLength ?? 0));
  const view = new DataView(out.buffer);
  view.setUint8(0, kind);
  view.setUint16(1, Math.floor(value / 2 ** 32));
  view.setUint32(3, value >>> 0);
  if (body) out.set(body, PREFIX_BYTES);
  return out;
}

function readValue(message: Uint8Array): number {
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  return view.getUint16(1) * 2 ** 32 + view.getUint32(3);
}

export class LaneBundle implements PeerTransport {
  private handlers?: TransportHandlers;
  private readonly early: Uint8Array[] = [];
  private readonly lanes = new Set<Lane>();
  private striped = false;
  private closed = false;

  private nextSeq = 0;
  private queue: Outgoing[] = [];
  private queuedBytes = 0;

  private expected = 0;
  private readonly held = new Map<number, Uint8Array>();
  private heldBytes = 0;

  constructor(private readonly primary: PeerTransport) {}

  /** Connections carrying data now, the primary included. */
  get laneCount(): number {
    return 1 + this.lanes.size;
  }

  get dataBufferedAmount(): number {
    let n = this.primary.dataBufferedAmount + this.queuedBytes;
    for (const lane of this.lanes) n += lane.link.bufferedAmount;
    return n;
  }

  get dataHighWater(): number | undefined {
    return this.striped ? this.laneCount * LANE_HIGH_WATER + SHARED_QUEUE_BYTES : undefined;
  }

  connect(handlers: TransportHandlers): void {
    this.handlers = handlers;
    this.primary.connect({
      onControl: (m) => handlers.onControl(m),
      onData: (m) => this.receive(m),
      onDataDrain: () => this.drained(),
      onClose: () => this.end(),
    });
    for (const frame of this.early.splice(0)) handlers.onData(frame);
  }

  sendControl(message: Uint8Array): void {
    this.primary.sendControl(message);
  }

  sendData(frame: Uint8Array): void {
    const seq = this.nextSeq++;
    if (!this.striped) {
      this.primary.sendData(frame);
      return;
    }
    this.enqueue({ seq, message: wrap(STRIPED, seq, frame) });
    this.pump();
  }

  /** Adds an open connection. Both sides must add it for it to be of use. */
  addLane(link: LaneLink): void {
    if (this.closed) {
      link.close();
      return;
    }
    const lane: Lane = { link, unconfirmed: [], confirmed: 0, received: 0 };
    this.lanes.add(lane);
    if (!this.striped) {
      this.striped = true;
      this.primary.setDataLowWater?.(LANE_LOW_WATER);
    }
    link.connect({
      onMessage: (m) => this.receive(m, lane),
      onDrain: () => this.drained(),
      onClose: () => this.dropLane(lane),
    });
    this.drained();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const lane of this.lanes) lane.link.close();
    this.lanes.clear();
    this.queue = [];
    this.held.clear();
    this.primary.close();
  }

  private end(): void {
    const handlers = this.handlers;
    this.close();
    handlers?.onClose();
  }

  private enqueue(...items: Outgoing[]): void {
    for (const i of items) this.queuedBytes += i.message.byteLength;
    this.queue.push(...items);
  }

  /** Gives waiting frames to the emptiest lanes, so faster lanes naturally carry more. */
  private pump(): void {
    while (this.queue.length > 0) {
      let best: Lane | null = null;
      let least = this.primary.dataBufferedAmount;
      for (const lane of this.lanes) {
        if (lane.link.bufferedAmount < least) {
          best = lane;
          least = lane.link.bufferedAmount;
        }
      }
      if (least >= LANE_HIGH_WATER) return;
      const next = this.queue.shift() as Outgoing;
      this.queuedBytes -= next.message.byteLength;
      if (best) {
        best.unconfirmed.push(next);
        best.link.send(next.message);
      } else {
        this.primary.sendData(next.message);
      }
    }
  }

  private drained(): void {
    this.pump();
    this.handlers?.onDataDrain();
  }

  private dropLane(lane: Lane): void {
    if (!this.lanes.delete(lane)) return;
    lane.link.close();
    if (lane.unconfirmed.length > 0) {
      // The receiver is likely waiting for exactly these, so they go before anything newer.
      const newer = this.queue;
      this.queue = [];
      this.enqueue(...lane.unconfirmed.splice(0));
      this.queue.push(...newer);
      this.queue.sort((a, b) => a.seq - b.seq);
    }
    this.drained();
  }

  private receive(message: Uint8Array, lane?: Lane): void {
    if (this.closed) return;
    const kind = message[0];
    if (kind === LANE_ACK && lane) {
      if (message.byteLength !== PREFIX_BYTES) {
        this.end();
        return;
      }
      const newly = readValue(message) - lane.confirmed;
      if (newly < 0 || newly > lane.unconfirmed.length) {
        this.end();
        return;
      }
      lane.unconfirmed.splice(0, newly);
      lane.confirmed += newly;
      return;
    }
    if (kind !== STRIPED) {
      // Sent before the first lane joined: in order by itself, and only ever on the primary.
      if (lane) {
        this.end();
        return;
      }
      this.deliver(message);
      return;
    }
    if (message.byteLength <= PREFIX_BYTES) {
      this.end();
      return;
    }
    if (lane && ++lane.received % ACK_EVERY === 0) lane.link.send(wrap(LANE_ACK, lane.received));

    const seq = readValue(message);
    // Already here: it was sent again after its first lane went quiet.
    if (seq < this.expected || this.held.has(seq)) return;
    const frame = message.subarray(PREFIX_BYTES);
    if (seq > this.expected) {
      this.heldBytes += frame.byteLength;
      if (this.heldBytes > MAX_REORDER_BYTES) {
        this.end();
        return;
      }
      this.held.set(seq, frame);
      return;
    }
    this.deliver(frame);
  }

  /** Hands over the expected frame and any held frames that follow it. */
  private deliver(frame: Uint8Array): void {
    let next: Uint8Array | undefined = frame;
    while (next) {
      this.expected++;
      if (this.handlers) this.handlers.onData(next);
      else this.early.push(next);
      next = this.held.get(this.expected);
      if (next) {
        this.held.delete(this.expected);
        this.heldBytes -= next.byteLength;
      }
    }
  }
}
