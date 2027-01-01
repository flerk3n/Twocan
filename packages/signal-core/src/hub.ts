import {
  type ConnectIntent,
  type ErrorCode,
  parseConnectIntent,
  type Report,
  type ServerMessage,
} from "@twocan/protocol";
import { parseClientMessage } from "./guard.ts";
import type { IceProvider } from "./ice.ts";
import { NameplateAllocator } from "./nameplates.ts";
import { NetworkKeyer } from "./network-key.ts";
import { DEFAULT_LIMITS, type Limits, RateLimiter } from "./rate-limit.ts";
import { grantIce, MemoryRelayLedger, type RelayLedger } from "./relay.ts";
import {
  CLOSE_POLICY,
  DEFAULT_TIMINGS,
  Room,
  type RoomEvent,
  type RoomHost,
  type RoomTimings,
} from "./room.ts";

/** Socket operations the hub needs from its runtime. */
export interface SocketSink {
  send(conn: string, text: string): void;
  close(conn: string, code: number, reason: string): void;
}

export interface Scheduler {
  /** Runs `fn` at `at` (epoch ms), replacing any earlier schedule for `id`. */
  set(id: string, at: number, fn: () => void): void;
  clear(id: string): void;
}

export interface Metrics {
  count(event: RoomEvent | HubEvent, by?: number): void;
  report(report: Report): void;
}

export type HubEvent =
  | "socket.opened"
  | "socket.refused"
  | "message.invalid"
  | "rate-limited.create"
  | "rate-limited.join"
  | "rate-limited.code"
  | "rate-limited.messages"
  | "rate-limited.sockets"
  | "nameplates.exhausted"
  | "ice.failed";

export type HubOptions = {
  sockets: SocketSink;
  scheduler: Scheduler;
  ice: IceProvider;
  metrics?: Metrics;
  now?: () => number;
  randomBytes?: (n: number) => Uint8Array;
  timings?: RoomTimings;
  limits?: Limits;
  /** Relay usage accounting. Defaults to in-memory with the default policy. */
  relay?: RelayLedger;
  /** STUN servers handed out when the relay is unavailable. */
  stunFallback?: { urls: string[] }[];
};

type Connection = {
  intent: ConnectIntent;
  network: string;
  messages: RateLimiter;
  roomId: string | null;
  /** First message is being handled; further messages wait. */
  busy: Promise<void>;
};

export const noopMetrics: Metrics = { count() {}, report() {} };

/**
 * All rooms of one process, in memory (self-hosting, and tests). The hosted service runs
 * the same `Room` logic inside one Durable Object per room instead.
 */
export class SignalHub {
  private readonly rooms = new Map<string, Room>();
  private readonly conns = new Map<string, Connection>();
  private readonly socketsPerNetwork = new Map<string, number>();
  private readonly nameplates = new NameplateAllocator();
  private readonly keyer: NetworkKeyer;
  private readonly creates: RateLimiter;
  private readonly joins: RateLimiter;
  private readonly codeJoins: RateLimiter;
  private readonly now: () => number;
  private readonly randomBytes: (n: number) => Uint8Array;
  private readonly metrics: Metrics;
  private readonly limits: Limits;
  private readonly timings: RoomTimings;
  private readonly relay: RelayLedger;
  private readonly stunFallback: { urls: string[] }[];

  constructor(private readonly options: HubOptions) {
    this.now = options.now ?? Date.now;
    this.randomBytes = options.randomBytes ?? ((n) => crypto.getRandomValues(new Uint8Array(n)));
    this.metrics = options.metrics ?? noopMetrics;
    this.limits = options.limits ?? DEFAULT_LIMITS;
    this.timings = options.timings ?? DEFAULT_TIMINGS;
    this.relay = options.relay ?? new MemoryRelayLedger(undefined, this.now);
    this.stunFallback = options.stunFallback ?? [{ urls: ["stun:stun.cloudflare.com:3478"] }];
    this.keyer = new NetworkKeyer(this.now, this.randomBytes);
    this.creates = new RateLimiter(this.limits.creates, this.now);
    this.joins = new RateLimiter(this.limits.joins, this.now);
    this.codeJoins = new RateLimiter(this.limits.codeJoins, this.now);
  }

  /** A WebSocket was accepted. `ip` is used only to derive the hashed network key. */
  open(conn: string, url: URL, ip: string): void {
    const intent = parseConnectIntent(url);
    const network = this.keyer.key(ip);
    if (!intent) {
      this.refuse(conn, "E_INTERNAL", "socket.refused");
      return;
    }
    const count = this.socketsPerNetwork.get(network) ?? 0;
    if (count >= this.limits.socketsPerNetwork) {
      this.refuse(conn, "E_RATE_LIMITED", "rate-limited.sockets");
      return;
    }
    this.socketsPerNetwork.set(network, count + 1);
    this.conns.set(conn, {
      intent,
      network,
      messages: new RateLimiter(this.limits.messages, this.now, 1),
      roomId: null,
      busy: Promise.resolve(),
    });
    this.metrics.count("socket.opened");
  }

  message(conn: string, text: unknown): Promise<void> {
    const c = this.conns.get(conn);
    if (!c) return Promise.resolve();
    const run = c.busy.then(() => this.handle(conn, c, text));
    c.busy = run.catch(() => {});
    return run;
  }

  close(conn: string): void {
    const c = this.conns.get(conn);
    if (!c) return;
    this.conns.delete(conn);
    const n = (this.socketsPerNetwork.get(c.network) ?? 1) - 1;
    if (n <= 0) this.socketsPerNetwork.delete(c.network);
    else this.socketsPerNetwork.set(c.network, n);
    if (c.roomId) this.rooms.get(c.roomId)?.disconnect(conn);
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  private async handle(conn: string, c: Connection, text: unknown): Promise<void> {
    if (!this.conns.has(conn)) return;
    if (!c.messages.take("m")) return this.refuse(conn, "E_RATE_LIMITED", "rate-limited.messages");
    const parsed = parseClientMessage(text);
    if (!parsed.ok) return this.refuse(conn, parsed.code, "message.invalid");
    const msg = parsed.message;

    if (msg.t === "report" && !c.roomId) {
      this.metrics.report(msg.report);
      return;
    }
    if (c.roomId) {
      const room = this.rooms.get(c.roomId);
      if (!room) return this.refuse(conn, "E_ROOM_NOT_FOUND");
      return room.receive(conn, msg);
    }

    const intent = c.intent;
    if (msg.t === "create" && intent.kind === "create") {
      if (!this.creates.take(c.network))
        return this.refuse(conn, "E_RATE_LIMITED", "rate-limited.create");
      const roomId = Room.newRoomId(this.randomBytes);
      const nameplate = this.nameplates.allocate(roomId);
      if (nameplate === null) return this.refuse(conn, "E_RATE_LIMITED", "nameplates.exhausted");
      c.roomId = roomId;
      try {
        const room = await Room.create(
          { roomId, nameplate, conn, browserToken: msg.browserToken },
          this.host(roomId),
          this.timings,
        );
        this.rooms.set(roomId, room);
      } catch {
        this.nameplates.release(nameplate, roomId);
        c.roomId = null;
        this.metrics.count("ice.failed");
        return this.refuse(conn, "E_SIGNAL_UNREACHABLE");
      }
      return;
    }

    if (
      ((msg.t === "join" && intent.kind === "room") ||
        // `room` too: clients from before `rejoin` had its own address.
        (msg.t === "rejoin" && (intent.kind === "rejoin" || intent.kind === "room"))) &&
      msg.roomId === intent.roomId
    ) {
      if (msg.t === "join" && !this.joins.take(c.network))
        return this.refuse(conn, "E_RATE_LIMITED", "rate-limited.join");
      return this.admit(conn, c, intent.roomId, msg);
    }

    if (msg.t === "join-code" && intent.kind === "code" && msg.nameplate === intent.nameplate) {
      if (!this.codeJoins.take(c.network))
        return this.refuse(conn, "E_RATE_LIMITED", "rate-limited.code");
      const roomId = this.nameplates.lookup(msg.nameplate);
      if (!roomId) return this.refuse(conn, "E_ROOM_NOT_FOUND");
      return this.admit(conn, c, roomId, msg);
    }

    return this.refuse(conn, "E_INTERNAL", "message.invalid");
  }

  private async admit(
    conn: string,
    c: Connection,
    roomId: string,
    msg: Parameters<Room["admit"]>[1],
  ): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) return this.refuse(conn, "E_ROOM_NOT_FOUND");
    c.roomId = roomId;
    try {
      await room.admit(conn, msg);
    } catch {
      this.metrics.count("ice.failed");
      return this.refuse(conn, "E_SIGNAL_UNREACHABLE");
    }
    if (room.roleOf(conn) === null) c.roomId = null;
  }

  private host(roomId: string): RoomHost {
    return {
      send: (conn, message: ServerMessage) =>
        this.options.sockets.send(conn, JSON.stringify(message)),
      close: (conn, code, reason) => this.options.sockets.close(conn, code, reason),
      setAlarm: (at) => {
        if (at === null) this.options.scheduler.clear(roomId);
        else this.options.scheduler.set(roomId, at, () => this.rooms.get(roomId)?.alarm());
      },
      persist: (state) => {
        if (state === null) {
          this.rooms.delete(roomId);
          this.options.scheduler.clear(roomId);
        }
      },
      releaseNameplate: (n, id) => this.nameplates.release(n, id),
      issueIce: (request) =>
        grantIce(this.options.ice, this.relay, request, this.stunFallback, this.now),
      recordRelay: (browserToken, allowanceBytes, poolBytes) => {
        void this.relay.record(browserToken, allowanceBytes, poolBytes);
      },
      report: (report) => this.metrics.report(report),
      now: this.now,
      randomBytes: this.randomBytes,
      count: (event) => this.metrics.count(event),
    };
  }

  private refuse(conn: string, code: ErrorCode, event?: HubEvent | RoomEvent): void {
    if (event) this.metrics.count(event);
    this.options.sockets.send(conn, JSON.stringify({ t: "error", code } satisfies ServerMessage));
    this.options.sockets.close(conn, CLOSE_POLICY, code);
  }
}
