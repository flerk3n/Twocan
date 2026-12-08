import {
  type ClientMessage,
  PROTOCOL_VERSION,
  type ServerMessage,
  toBase64Url,
} from "@twocan/protocol";
import { type HubOptions, type Metrics, type Scheduler, SignalHub } from "./hub.ts";
import { stunOnlyProvider } from "./ice.ts";
import type { RoomEvent } from "./room.ts";

/** Test-only: a hub with fake sockets, a manual clock and a manual scheduler. */

type WithoutVersion<T> = T extends unknown ? Omit<T, "v"> & { v?: number } : never;

export class ManualClock {
  t = 1_800_000_000_000;
  now = () => this.t;
}

export class ManualScheduler implements Scheduler {
  private readonly jobs = new Map<string, { at: number; fn: () => void }>();
  constructor(private readonly clock: ManualClock) {}
  set(id: string, at: number, fn: () => void) {
    this.jobs.set(id, { at, fn });
  }
  clear(id: string) {
    this.jobs.delete(id);
  }
  /** Moves time forward and runs due jobs. */
  advance(ms: number) {
    this.clock.t += ms;
    for (const [id, job] of [...this.jobs]) {
      if (job.at <= this.clock.t) {
        this.jobs.delete(id);
        job.fn();
      }
    }
  }
}

export class FakeClient {
  readonly inbox: ServerMessage[] = [];
  closed: { code: number; reason: string } | null = null;

  constructor(
    readonly id: string,
    private readonly hub: SignalHub,
  ) {}

  send(msg: WithoutVersion<ClientMessage>): Promise<void> {
    return this.hub.message(this.id, JSON.stringify({ v: PROTOCOL_VERSION, ...msg }));
  }

  raw(text: string): Promise<void> {
    return this.hub.message(this.id, text);
  }

  disconnect(): void {
    this.hub.close(this.id);
  }

  last(): ServerMessage | undefined {
    return this.inbox.at(-1);
  }

  of<T extends ServerMessage["t"]>(t: T): Extract<ServerMessage, { t: T }>[] {
    return this.inbox.filter((m): m is Extract<ServerMessage, { t: T }> => m.t === t);
  }
}

export function testHub(overrides: Partial<HubOptions> = {}) {
  const clock = new ManualClock();
  const scheduler = new ManualScheduler(clock);
  const clients = new Map<string, FakeClient>();
  const counts = new Map<string, number>();
  const metrics: Metrics = {
    count: (e: string, by = 1) => counts.set(e, (counts.get(e) ?? 0) + by),
    report: () => counts.set("report", (counts.get("report") ?? 0) + 1),
  };
  let seq = 0;
  const hub = new SignalHub({
    sockets: {
      send: (conn, text) => clients.get(conn)?.inbox.push(JSON.parse(text)),
      close: (conn, code, reason) => {
        const c = clients.get(conn);
        if (c && !c.closed) {
          c.closed = { code, reason };
          hub.close(conn);
        }
      },
    },
    scheduler,
    ice: stunOnlyProvider(),
    metrics,
    now: clock.now,
    ...overrides,
  });
  const connect = (query = "", ip = "203.0.113.7") => {
    const c = new FakeClient(`c${++seq}`, hub);
    clients.set(c.id, c);
    hub.open(c.id, new URL(`wss://signal.test/v1/ws${query}`), ip);
    return c;
  };
  const count = (e: RoomEvent | string) => counts.get(e) ?? 0;
  return { hub, clock, scheduler, connect, count };
}

export const token = (n = 1) => toBase64Url(new Uint8Array(16).fill(n));
