import type { ReceiverFlow, SenderFlow, SenderWait, TransferStore } from "@twocan/engine";
import type { ConnectionType } from "@twocan/protocol";
import type { Connection } from "../net/connection.ts";
import type { PathStats } from "../net/path-stats.ts";
import { connectionOf } from "../net/path-stats.ts";
import type { LocalNetwork } from "../net/peer.ts";
import { Observable } from "./observable.ts";

/**
 * The "Connection details" readout: samples the network path and the engine's flow numbers
 * once a second during a transfer, and turns them into a report the user can copy. The report
 * has no file names, codes, links or IP addresses.
 */

export type DiagSample = {
  /** Seconds since sampling started. */
  t: number;
  /** File bytes done on this side. */
  bytes: number;
  rttMs: number | null;
  /** Wire bytes sent (sender) or received (receiver) on the chosen path. */
  wire: number | null;
  inFlight?: number;
  buffered?: number;
  waitingOn?: SenderWait;
  queued?: number;
};

export type DiagView = {
  role: "sender" | "receiver";
  /** Connection type when the transfer started, and now (the path can change). */
  connection: ConnectionType;
  connectionNow: ConnectionType;
  /** How the receiver saves: straight to disk or into browser storage. */
  sink: string | null;
  network: LocalNetwork;
  path: PathStats | null;
  /** Connections carrying file data side by side. */
  lanes: number;
  sender: SenderFlow | null;
  receiver: ReceiverFlow | null;
  samples: DiagSample[];
  /** Seconds between samples (grows on long transfers to keep the history short). */
  step: number;
  running: boolean;
};

type Source = {
  role: "sender" | "receiver";
  connection: ConnectionType;
  peer: Pick<Connection, "pathStats" | "localNetwork" | "laneCount">;
  store: TransferStore;
  sink: () => string | null;
  sender?: () => SenderFlow;
  receiver?: () => ReceiverFlow;
};

const MAX_SAMPLES = 600;

export class Diagnostics {
  readonly view = new Observable<DiagView | null>(null);
  private source?: Source;
  private timer?: ReturnType<typeof setInterval>;
  private started = 0;
  private samples: DiagSample[] = [];
  private every = 1;
  private ticks = 0;
  private busy = false;

  /** Starts sampling. Polling here is fine: this is not on the transfer's hot path. */
  start(source: Source): void {
    this.source = source;
    this.started = performance.now();
    void this.sample();
    this.timer = setInterval(() => {
      if (++this.ticks % this.every === 0) void this.sample();
    }, 1000);
  }

  /** Takes a last sample and stops. The readout and report stay available. */
  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    void this.sample(true);
  }

  private async sample(final = false): Promise<void> {
    const src = this.source;
    if (!src || (this.busy && !final)) return;
    this.busy = true;
    try {
      const path = await src.peer.pathStats();
      const sender = src.sender?.() ?? null;
      const receiver = src.receiver?.() ?? null;
      const s: DiagSample = {
        t: Math.round((performance.now() - this.started) / 100) / 10,
        bytes: src.store.getSnapshot().doneBytes,
        rttMs: path?.rttMs ?? null,
        wire: (src.role === "sender" ? path?.wireSent : path?.wireReceived) ?? null,
        ...(sender
          ? { inFlight: sender.inFlight, buffered: sender.buffered, waitingOn: sender.waitingOn }
          : {}),
        ...(receiver ? { queued: receiver.queued } : {}),
      };
      this.samples.push(s);
      if (this.samples.length > MAX_SAMPLES) {
        this.samples = this.samples.filter((_, i) => i % 2 === 0);
        this.every *= 2;
      }
      const prev = this.view.get();
      this.view.set({
        role: src.role,
        connection: src.connection,
        connectionNow: path ? connectionOf(path) : (prev?.connectionNow ?? src.connection),
        sink: src.sink(),
        network: src.peer.localNetwork(),
        path: path ?? prev?.path ?? null,
        lanes: path ? src.peer.laneCount : (prev?.lanes ?? 1),
        sender,
        receiver,
        samples: [...this.samples],
        step: this.every,
        running: this.timer !== undefined,
      });
    } finally {
      this.busy = false;
    }
  }

  /** Plain-text JSON for bug reports and test notes. */
  report(): string {
    const v = this.view.get();
    return JSON.stringify(
      {
        app: "twocan",
        at: new Date().toISOString(),
        browser: navigator.userAgent,
        ...(v ?? {}),
        summary: v ? summarize(v) : null,
      },
      null,
      1,
    );
  }
}

export type Summary = {
  seconds: number;
  bytes: number;
  avgBytesPerSec: number;
  rttMin: number | null;
  rttMax: number | null;
  /** Wire bytes over file bytes, minus one: headers plus resent packets. */
  wireOverhead: number | null;
  /** Share of connectivity checks that went unanswered. */
  checksLost: number | null;
};

export function summarize(v: DiagView): Summary {
  const first = v.samples[0];
  const last = v.samples.at(-1);
  const seconds = first && last ? last.t - first.t : 0;
  const bytes = last?.bytes ?? 0;
  const rtts = v.samples.map((s) => s.rttMs).filter((r): r is number => r !== null);
  const payload = v.role === "sender" ? (v.sender?.sentBytes ?? 0) : bytes;
  const wire = last?.wire ?? null;
  const p = v.path;
  return {
    seconds,
    bytes,
    avgBytesPerSec: seconds > 0 ? (bytes - (first?.bytes ?? 0)) / seconds : 0,
    rttMin: rtts.length ? Math.min(...rtts) : null,
    rttMax: rtts.length ? Math.max(...rtts) : null,
    wireOverhead: wire !== null && payload > 1_000_000 ? wire / payload - 1 : null,
    checksLost:
      p?.checksSent && p.checksAnswered !== null
        ? Math.max(0, 1 - p.checksAnswered / p.checksSent)
        : null,
  };
}

/** Bytes per second between consecutive samples, for the chart. */
export function speeds(samples: readonly DiagSample[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1] as DiagSample;
    const b = samples[i] as DiagSample;
    const dt = b.t - a.t;
    out.push(dt > 0 ? (b.bytes - a.bytes) / dt : 0);
  }
  return out;
}
