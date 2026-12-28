import {
  type ClientMessage,
  type ErrorCode,
  type IceServer,
  RELAY_UNIT_BYTES,
  RESUME_WINDOW_MS,
  type RelayStatus,
  type Report,
  ROOM_ID_BYTES,
  type ServerMessage,
  SID_BYTES,
  TOKEN_BYTES,
  toBase64Url,
} from "@twocan/protocol";

/**
 * One room: a sender slot and at most one receiver slot.
 * Pure logic. Adapters deliver events and implement `RoomHost`; the room never touches sockets,
 * timers or storage directly, so the Cloudflare and Node adapters behave identically.
 */

export type Role = "sender" | "receiver";

/** Room timing. Values are the defaults; tests and self-hosters may change them. */
export type RoomTimings = {
  /** A room nobody joined closes after this long. */
  waitingTtlMs: number;
  /** A disconnected member keeps its slot this long. */
  graceMs: number;
  /** The same once both sides have confirmed: longer than they try to resume a transfer. */
  resumeGraceMs: number;
  /** Hard cap on a room's lifetime. */
  maxLifetimeMs: number;
  /** Failed key confirmations before the room closes. */
  maxFailures: number;
};

export const DEFAULT_TIMINGS: RoomTimings = {
  waitingTtlMs: 30 * 60_000,
  graceMs: 60_000,
  resumeGraceMs: RESUME_WINDOW_MS + 30_000,
  maxLifetimeMs: 48 * 60 * 60_000,
  maxFailures: 3,
};

/** Messages kept for a member during its reconnect grace, and their total size. */
const MAX_BUFFERED_MESSAGES = 64;
const MAX_BUFFERED_CHARS = 256 * 1024;

type Slot = {
  token: string;
  browserToken: string;
  conn: string | null;
  disconnectedAt: number | null;
};

export type RoomPhase = "waiting" | "paired" | "confirmed" | "closed";

/** Everything needed to restore a room after the adapter loses memory (e.g. hibernation). */
export type RoomState = {
  roomId: string;
  nameplate: number | null;
  phase: RoomPhase;
  createdAt: number;
  sid: string | null;
  failures: number;
  sender: Slot;
  receiver: Slot | null;
  /** Relayed bytes each side has reported so far. */
  relayed: { sender: number; receiver: number };
};

export type IceRequest = { roomId: string; role: Role; browserToken: string };
export type IceGrant = { ice: IceServer[]; relay: RelayStatus };

export interface RoomHost {
  send(conn: string, message: ServerMessage): void;
  /** Closes a socket. Messages sent before are still delivered. */
  close(conn: string, code: number, reason: string): void;
  /** One alarm per room; `null` cancels it. */
  setAlarm(at: number | null): void;
  /** Saves state after every change; `null` means the room is gone. */
  persist(state: RoomState | null): void;
  releaseNameplate(nameplate: number, roomId: string): void;
  /** ICE servers plus relay status; TURN is left out when the relay policy says no. */
  issueIce(request: IceRequest): Promise<IceGrant>;
  /**
   * Charges relay usage: `allowanceBytes` to this browser, `poolBytes` to the shared pool.
   * Both sides report, so the pool is charged the larger of the two reports, once.
   */
  recordRelay(browserToken: string, allowanceBytes: number, poolBytes: number): void;
  /** Aggregate outcome counters. */
  report(report: Report): void;
  now(): number;
  randomBytes(length: number): Uint8Array;
  /** Aggregate counters only; never identifiers. */
  count(event: RoomEvent): void;
}

export type RoomEvent =
  | "room.created"
  | "room.joined.link"
  | "room.joined.code"
  | "room.confirmed"
  | "room.bad-key"
  | "room.too-many-failures"
  | "room.intruder"
  | "room.expired"
  | "room.cancelled"
  | "room.member-gone"
  | "room.rejoined";

export const CLOSE_NORMAL = 1000;
export const CLOSE_POLICY = 1008;

export class Room {
  /** Messages for a member that is reconnecting. In memory only; lost if the adapter restarts. */
  private readonly buffered: Record<Role, string[]> = { sender: [], receiver: [] };
  private readonly bufferedChars: Record<Role, number> = { sender: 0, receiver: 0 };

  private constructor(
    private state: RoomState,
    private readonly host: RoomHost,
    private readonly timings: RoomTimings,
  ) {}

  static newRoomId(randomBytes: (n: number) => Uint8Array): string {
    return toBase64Url(randomBytes(ROOM_ID_BYTES));
  }

  static restore(state: RoomState, host: RoomHost, timings = DEFAULT_TIMINGS): Room {
    const copy = structuredClone(state);
    copy.relayed ??= { sender: 0, receiver: 0 };
    return new Room(copy, host, timings);
  }

  /** Creates the room for a `create` message on a fresh socket. */
  static async create(
    args: { roomId: string; nameplate: number; conn: string; browserToken: string },
    host: RoomHost,
    timings = DEFAULT_TIMINGS,
  ): Promise<Room> {
    const now = host.now();
    const room = new Room(
      {
        roomId: args.roomId,
        nameplate: args.nameplate,
        phase: "waiting",
        createdAt: now,
        sid: null,
        failures: 0,
        sender: {
          token: toBase64Url(host.randomBytes(TOKEN_BYTES)),
          browserToken: args.browserToken,
          conn: args.conn,
          disconnectedAt: null,
        },
        receiver: null,
        relayed: { sender: 0, receiver: 0 },
      },
      host,
      timings,
    );
    const { ice, relay } = await host.issueIce({
      roomId: args.roomId,
      role: "sender",
      browserToken: args.browserToken,
    });
    room.save();
    host.count("room.created");
    host.send(args.conn, {
      t: "created",
      roomId: args.roomId,
      nameplate: args.nameplate,
      expiresAt: now + timings.waitingTtlMs,
      token: room.state.sender.token,
      ice,
      relay,
    });
    return room;
  }

  get snapshot(): Readonly<RoomState> {
    return this.state;
  }

  get closed(): boolean {
    return this.state.phase === "closed";
  }

  roleOf(conn: string): Role | null {
    if (this.state.sender.conn === conn) return "sender";
    if (this.state.receiver?.conn === conn) return "receiver";
    return null;
  }

  /** First message on a socket that is not yet a member: `join`, `join-code` or `rejoin`. */
  async admit(conn: string, msg: ClientMessage): Promise<void> {
    if (this.closed) return this.refuse(conn, "E_ROOM_NOT_FOUND");
    switch (msg.t) {
      case "join":
        if (msg.roomId !== this.state.roomId) return this.refuse(conn, "E_ROOM_NOT_FOUND");
        return this.join(conn, msg.browserToken, "link");
      case "join-code":
        if (this.state.nameplate === null || msg.nameplate !== this.state.nameplate) {
          return this.refuse(conn, "E_ROOM_NOT_FOUND");
        }
        return this.join(conn, msg.browserToken, "code");
      case "rejoin":
        if (msg.roomId !== this.state.roomId) return this.refuse(conn, "E_ROOM_NOT_FOUND");
        return this.rejoin(conn, msg.token);
      default:
        return this.refuse(conn, "E_INTERNAL");
    }
  }

  /** A message from a member socket. */
  async receive(conn: string, msg: ClientMessage): Promise<void> {
    const role = this.roleOf(conn);
    if (!role || this.closed) return this.refuse(conn, "E_ROOM_NOT_FOUND");
    switch (msg.t) {
      case "signal":
        return this.forward(role, msg.payload);
      case "reject":
        if (role !== "sender") return this.refuse(conn, "E_INTERNAL");
        return this.rejectReceiver(msg.reason);
      case "confirmed":
        if (role !== "sender" || this.state.phase !== "paired")
          return this.refuse(conn, "E_INTERNAL");
        this.state.phase = "confirmed";
        this.releaseNameplate();
        this.save();
        this.host.count("room.confirmed");
        return;
      case "refresh-ice": {
        const slot = this.slot(role);
        const { ice, relay } = await this.host.issueIce({
          roomId: this.state.roomId,
          role,
          browserToken: slot.browserToken,
        });
        if (slot.conn === conn) this.host.send(conn, { t: "ice", ice, relay });
        return;
      }
      case "close":
        this.host.count("room.cancelled");
        return this.closeRoom("cancelled");
      case "ping":
        this.host.send(conn, { t: "pong" });
        return;
      case "report":
        this.onReport(role, msg.report);
        return;
      case "create":
      case "join":
      case "join-code":
      case "rejoin":
        return this.refuse(conn, "E_INTERNAL");
    }
  }

  /** A member's socket closed. */
  disconnect(conn: string): void {
    const role = this.roleOf(conn);
    if (!role || this.closed) return;
    const peer = this.peerSlot(role);
    if (peer?.conn) this.host.send(peer.conn, { t: "peer-left" });
    // A receiver that leaves before key confirmation frees the slot at once, so a reload or the
    // right person can join without waiting out the grace period.
    if (role === "receiver" && this.state.phase === "paired") {
      this.clearReceiver();
      this.save();
      return;
    }
    const slot = this.slot(role);
    slot.conn = null;
    slot.disconnectedAt = this.host.now();
    this.save();
  }

  /** The alarm fired: apply whichever deadlines have passed. */
  alarm(): void {
    if (this.closed) return;
    const now = this.host.now();
    const s = this.state;
    const t = this.timings;
    if (now >= s.createdAt + t.maxLifetimeMs) {
      this.closeRoom("expired");
      return;
    }
    if (s.phase === "waiting" && now >= s.createdAt + t.waitingTtlMs) {
      this.host.count("room.expired");
      this.closeRoom("expired");
      return;
    }
    if (s.sender.disconnectedAt !== null && now >= s.sender.disconnectedAt + this.grace) {
      this.host.count("room.member-gone");
      this.closeRoom("sender-gone");
      return;
    }
    const r = s.receiver;
    if (r?.disconnectedAt != null && now >= r.disconnectedAt + this.grace) {
      this.host.count("room.member-gone");
      if (s.phase === "confirmed") {
        this.closeRoom("receiver-gone");
        return;
      }
      // Never confirmed: free the slot so the right person can still join.
      this.clearReceiver();
      this.save();
      return;
    }
    this.save();
  }

  private async join(conn: string, browserToken: string, via: "link" | "code"): Promise<void> {
    if (this.state.receiver || this.state.phase !== "waiting") {
      this.host.count("room.intruder");
      if (this.state.sender.conn) this.host.send(this.state.sender.conn, { t: "intruder" });
      return this.refuse(conn, "E_ROOM_FULL");
    }
    const sid = toBase64Url(this.host.randomBytes(SID_BYTES));
    const token = toBase64Url(this.host.randomBytes(TOKEN_BYTES));
    this.state.receiver = { token, browserToken, conn, disconnectedAt: null };
    this.state.sid = sid;
    this.state.phase = "paired";
    this.save();
    let grant: IceGrant;
    try {
      grant = await this.host.issueIce({
        roomId: this.state.roomId,
        role: "receiver",
        browserToken,
      });
    } catch (error) {
      // Free the slot at once so a retry can join.
      if (this.state.receiver?.conn === conn) {
        this.clearReceiver();
        this.save();
      }
      throw error;
    }
    if (this.state.receiver?.conn !== conn) return;
    this.host.count(via === "link" ? "room.joined.link" : "room.joined.code");
    this.host.send(conn, {
      t: "joined",
      roomId: this.state.roomId,
      sid,
      token,
      ice: grant.ice,
      relay: grant.relay,
    });
    if (this.state.sender.conn) this.host.send(this.state.sender.conn, { t: "peer-joined", sid });
  }

  /** Counts the outcome and charges relayed bytes. Reports only ever increase usage. */
  private onReport(role: Role, report: Report): void {
    this.host.report(report);
    const bytes = report.relayedUnits * RELAY_UNIT_BYTES;
    const before = this.state.relayed;
    if (bytes <= before[role]) return;
    const after = { ...before, [role]: bytes };
    const poolDelta =
      Math.max(after.sender, after.receiver) - Math.max(before.sender, before.receiver);
    this.state.relayed = after;
    this.host.recordRelay(this.slot(role).browserToken, bytes - before[role], poolDelta);
    this.save();
  }

  private rejoin(conn: string, token: string): void {
    const role: Role | null =
      this.state.sender.token === token
        ? "sender"
        : this.state.receiver?.token === token
          ? "receiver"
          : null;
    if (!role) {
      this.refuse(conn, "E_ROOM_NOT_FOUND");
      return;
    }
    const slot = this.slot(role);
    if (slot.conn && slot.conn !== conn) this.host.close(slot.conn, CLOSE_NORMAL, "replaced");
    slot.conn = conn;
    slot.disconnectedAt = null;
    this.save();
    this.host.count("room.rejoined");
    const peer = this.peerSlot(role);
    this.host.send(conn, {
      t: "rejoined",
      roomId: this.state.roomId,
      sid: this.state.sid,
      peerConnected: Boolean(peer?.conn),
    });
    for (const payload of this.buffered[role].splice(0))
      this.host.send(conn, { t: "signal", payload });
    this.bufferedChars[role] = 0;
    if (peer?.conn) this.host.send(peer.conn, { t: "peer-back" });
  }

  private forward(from: Role, payload: string): void {
    const to: Role = from === "sender" ? "receiver" : "sender";
    const target = this.peerSlot(from);
    if (!target) return; // No peer yet: nothing to forward to. Clients only signal once paired.
    if (target.conn) {
      this.host.send(target.conn, { t: "signal", payload });
      return;
    }
    // Peer is reconnecting: keep a bounded backlog.
    if (
      this.buffered[to].length >= MAX_BUFFERED_MESSAGES ||
      this.bufferedChars[to] + payload.length > MAX_BUFFERED_CHARS
    ) {
      return;
    }
    this.buffered[to].push(payload);
    this.bufferedChars[to] += payload.length;
  }

  private rejectReceiver(reason: "bad-key" | "declined"): void {
    const r = this.state.receiver;
    if (!r || this.state.phase !== "paired") return;
    if (r.conn) {
      this.host.send(r.conn, {
        t: "error",
        code: reason === "bad-key" ? "E_BAD_CODE" : "E_DECLINED",
      });
      this.host.close(r.conn, CLOSE_NORMAL, reason);
    }
    this.clearReceiver();
    if (reason === "bad-key") {
      this.state.failures++;
      this.host.count("room.bad-key");
      if (this.state.failures >= this.timings.maxFailures) {
        this.host.count("room.too-many-failures");
        this.closeRoom("too-many-failures");
        return;
      }
    }
    this.save();
  }

  private clearReceiver(): void {
    this.state.receiver = null;
    this.state.sid = null;
    this.state.phase = "waiting";
    this.buffered.receiver = [];
    this.buffered.sender = [];
    this.bufferedChars.receiver = 0;
    this.bufferedChars.sender = 0;
  }

  private closeRoom(
    reason: "expired" | "cancelled" | "too-many-failures" | "sender-gone" | "receiver-gone",
  ): void {
    if (this.closed) return;
    this.releaseNameplate();
    for (const slot of [this.state.sender, this.state.receiver]) {
      if (!slot?.conn) continue;
      this.host.send(slot.conn, { t: "room-closed", reason });
      this.host.close(slot.conn, CLOSE_NORMAL, reason);
      slot.conn = null;
    }
    this.state.phase = "closed";
    this.host.setAlarm(null);
    this.host.persist(null);
  }

  private releaseNameplate(): void {
    if (this.state.nameplate === null) return;
    this.host.releaseNameplate(this.state.nameplate, this.state.roomId);
    this.state.nameplate = null;
  }

  private refuse(conn: string, code: ErrorCode): void {
    this.host.send(conn, { t: "error", code });
    this.host.close(conn, CLOSE_POLICY, code);
  }

  private get grace(): number {
    return this.state.phase === "confirmed" ? this.timings.resumeGraceMs : this.timings.graceMs;
  }

  private slot(role: Role): Slot {
    return role === "sender" ? this.state.sender : (this.state.receiver as Slot);
  }

  private peerSlot(role: Role): Slot | null {
    return role === "sender" ? this.state.receiver : this.state.sender;
  }

  /** Persists state and re-arms the alarm for the earliest deadline. */
  private save(): void {
    if (this.closed) return;
    const s = this.state;
    const t = this.timings;
    const deadlines = [s.createdAt + t.maxLifetimeMs];
    if (s.phase === "waiting") deadlines.push(s.createdAt + t.waitingTtlMs);
    if (s.sender.disconnectedAt !== null) deadlines.push(s.sender.disconnectedAt + this.grace);
    if (s.receiver?.disconnectedAt != null) deadlines.push(s.receiver.disconnectedAt + this.grace);
    this.host.setAlarm(Math.min(...deadlines));
    this.host.persist(s);
  }
}
