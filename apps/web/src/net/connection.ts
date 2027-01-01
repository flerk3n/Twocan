import { ResumableTransport, type SealedSignaling } from "@twocan/engine";
import {
  type ConnectionType,
  type ErrorCode,
  type IceServer,
  RESUME_WINDOW_MS,
} from "@twocan/protocol";
import type { PathStats } from "./path-stats.ts";
import {
  type LocalNetwork,
  Peer,
  type PeerReady,
  type PeerSignal,
  peerSignalSchema,
} from "./peer.ts";
import type { SignalClient } from "./signal-client.ts";

/** A connection that stays silent this long is replaced rather than waited for. */
const SILENT_MS = 3_000;
/** Longest one attempt may take. A lost message costs at most this much. */
const ATTEMPT_MS = 12_000;
/** The receiver asks for a new connection again this often. */
const ASK_EVERY_MS = 6_000;
/** An offer this recent may simply not have reached the receiver yet. */
const YOUNG_MS = 2_000;
/** Relay credentials last 1 hour; refresh well before. */
const ICE_REFRESH_MS = 45 * 60_000;
const FRESH_ICE_MS = 3_000;

export type ConnectionOptions = {
  role: "sender" | "receiver";
  signaling: SealedSignaling;
  client: SignalClient;
  room: { roomId: string; token: string };
  ice: IceServer[];
  /** The path changed: lost, or back, maybe of another kind than before. */
  onChange(state: { connection: ConnectionType; reconnecting: boolean }): void;
  /** There is no way back. */
  onLost(code: ErrorCode): void;
  /** Why a new connection of this kind may not be used, if so. */
  refuse(connection: ConnectionType): ErrorCode | null;
  /** File bytes transferred, and still to go. */
  progress(): { done: number; left: number };
};

/**
 * The link between the two browsers for one transfer. When it breaks (Wi-Fi to mobile data, a
 * router restart, a laptop that slept), both sides return to their room on the signal server,
 * set up a new WebRTC connection and the transfer continues where it was.
 *
 * Only the sender offers. The receiver asks for an offer when it notices first. Attempts are
 * numbered, so messages of an abandoned one are ignored.
 */
export class Connection {
  readonly ready: Promise<PeerReady>;
  private peer: Peer;
  private attempt = 0;
  private attemptAt = 0;
  private cancelAttempt?: () => void;
  private transport?: ResumableTransport;
  private connection: ConnectionType = "none";
  private peerCanResume = false;
  private peerTakesMore = false;
  private reconnecting = false;
  /** Counts losses, so work left over from an earlier one stops. */
  private round = 0;
  private roomGone = false;
  private closed = false;
  private ice: IceServer[];
  private gotIce?: () => void;
  private giveUp?: ReturnType<typeof setTimeout>;
  private refresh?: ReturnType<typeof setInterval>;
  private relayedBefore = 0;
  private relayedFrom: number | null = null;

  constructor(private readonly options: ConnectionOptions) {
    this.ice = options.ice;
    // Before any offer or answer, so each side knows by the time they are connected. Older
    // versions ignore it, never say it, and keep working without resume.
    void this.send({ t: "resume" });
    void this.send({ t: "more" });
    this.peer = this.newPeer(0);
    // Last: messages that are already here are handled at once, and need the peer.
    options.signaling.onMessage(
      (m) => this.onSignal(m),
      // Later on, a bad message is dropped: the next attempt does not depend on it.
      () => {
        if (!this.transport) this.peer.close();
      },
    );
    this.ready = this.peer.ready.then((first) => this.start(first));
    this.ready.catch(() => {});
  }

  /** Sender only: opens extra connections if this path gains from them. */
  openLanes(): Promise<void> {
    return this.peer.openLanes(this.options.progress().left);
  }

  updateIce(ice: IceServer[]): void {
    this.ice = ice;
    this.gotIce?.();
    if (!this.closed) this.peer.updateIce(ice);
  }

  /** The room closed. A transfer that is running does not need it, but cannot reconnect. */
  roomClosed(onPurpose: boolean): void {
    this.roomGone = true;
    if (this.reconnecting) this.lose(onPurpose ? "E_PEER_LEFT" : "E_RESUME_TIMEOUT");
  }

  /** Whether another batch can follow on this connection. Known once `ready`. */
  get takesMore(): boolean {
    return this.peerTakesMore && this.transport !== undefined && !this.roomGone && !this.closed;
  }

  /** File bytes that went through the relay. */
  relayedBytes(): number {
    const now = this.relayedFrom === null ? 0 : this.options.progress().done - this.relayedFrom;
    return this.relayedBefore + now;
  }

  /** Waits for the other side to have the last messages, but not for long. */
  async delivered(limitMs: number): Promise<void> {
    if (this.transport) await Promise.race([this.transport.delivered(), wait(limitMs)]);
  }

  get laneCount(): number {
    return this.peer.laneCount;
  }
  pathStats(): Promise<PathStats | null> {
    return this.peer.pathStats();
  }
  localNetwork(): LocalNetwork {
    return this.peer.localNetwork();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.reconnecting = false;
    clearTimeout(this.giveUp);
    clearInterval(this.refresh);
    this.cancelAttempt?.();
    this.transport?.detach();
    this.peer.close();
  }

  private newPeer(attempt: number): Peer {
    this.attempt = attempt;
    this.attemptAt = performance.now();
    const gen = attempt > 0 ? { gen: attempt } : {};
    return new Peer(this.options.role, this.ice, (m) => this.send({ ...m, ...gen }), {
      ...(attempt > 0 ? { timeoutMs: ATTEMPT_MS } : {}),
      silentMs: SILENT_MS,
      onSilent: () => {
        if (this.transport && attempt === this.attempt && !this.reconnecting) this.down(true);
      },
    });
  }

  private start(first: PeerReady): PeerReady {
    this.connected(first.connection);
    if (!this.peerCanResume) return first;
    this.options.client.hold(this.options.room);
    this.transport = new ResumableTransport();
    this.transport.onDown = () => this.down(true);
    this.transport.attach(first.transport, false);
    return { transport: this.transport, connection: first.connection };
  }

  private async send(message: PeerSignal): Promise<void> {
    if (!this.closed) await this.options.signaling.send(message);
  }

  private onSignal(raw: unknown): void {
    const parsed = peerSignalSchema.safeParse(raw);
    if (!parsed.success || this.closed) return;
    const m = parsed.data;
    if (m.t === "resume") {
      this.peerCanResume = true;
      return;
    }
    if (m.t === "more") {
      this.peerTakesMore = true;
      return;
    }
    if (m.t === "lost") {
      this.onPeerLost(m.gen);
      return;
    }
    const gen = m.gen ?? 0;
    if (
      this.transport &&
      this.options.role === "receiver" &&
      m.t === "sdp" &&
      m.type === "offer" &&
      gen > this.attempt
    ) {
      // The sender noticed first, or is trying again.
      this.down(false);
      if (this.closed) return;
      this.replacePeer(gen);
      void this.finishAttempt();
    }
    if (gen === this.attempt) void this.peer.onSignal(m);
  }

  /** Sender: the receiver has lost the connection of attempt `gen` and waits for a new offer. */
  private onPeerLost(gen: number): void {
    if (!this.transport || this.options.role !== "sender") return;
    const seen = gen === this.attempt;
    if (!this.reconnecting) {
      // If it has not seen the attempt that is working now, this message is an old one.
      if (seen) this.down(false);
      return;
    }
    // It failed there, or the offer got lost: start over instead of waiting for the timeout.
    if (seen || performance.now() - this.attemptAt > YOUNG_MS) this.cancelAttempt?.();
  }

  /** The connection is gone. `alone`: noticed here, so the signal connection may be dead too. */
  private down(alone: boolean): void {
    if (this.closed || this.reconnecting) return;
    this.settleRelayed();
    this.transport?.detach();
    this.peer.close();
    if (this.roomGone) {
      this.lose("E_PEER_LEFT");
      return;
    }
    this.reconnecting = true;
    this.options.onChange({ connection: this.connection, reconnecting: true });
    this.giveUp = setTimeout(() => this.lose("E_RESUME_TIMEOUT"), RESUME_WINDOW_MS);
    void this.reconnect(alone, ++this.round);
  }

  private async reconnect(alone: boolean, round: number): Promise<void> {
    const active = () => this.reconnecting && round === this.round;
    const lostAt = performance.now();
    for (let tries = 0; active(); tries++) {
      // An offer that arrived meanwhile is being worked on.
      const trying =
        this.options.role === "receiver" &&
        this.attemptAt > lostAt &&
        performance.now() - this.attemptAt < ATTEMPT_MS;
      if (trying) {
        await wait(ASK_EVERY_MS);
        continue;
      }
      // A socket can look open long after its network is gone. Later on, one that still answers
      // is kept: replacing it could lose a message on its way.
      if (tries === 0 ? alone : !(await this.options.client.responds())) {
        try {
          await this.options.client.rejoin();
        } catch {
          if (active()) this.lose("E_RESUME_TIMEOUT");
          return;
        }
      }
      if (tries === 0) await this.freshIce();
      if (!active()) return;
      if (this.options.role === "sender") {
        this.replacePeer(this.attempt + 1);
        await this.finishAttempt();
      } else {
        // Skipped if an offer came in while this side was returning to the room.
        if (this.attemptAt < lostAt || tries > 0) void this.send({ t: "lost", gen: this.attempt });
        await wait(ASK_EVERY_MS);
      }
    }
  }

  private replacePeer(attempt: number): void {
    this.cancelAttempt?.();
    this.peer.close();
    this.peer = this.newPeer(attempt);
  }

  /** Waits for the current attempt. On success, the transfer moves onto it. */
  private async finishAttempt(): Promise<void> {
    const { peer } = this;
    const cancelled = new Promise<null>((resolve) => {
      this.cancelAttempt = () => resolve(null);
    });
    const result = await Promise.race([peer.ready.catch(() => null), cancelled]);
    if (this.closed || this.peer !== peer) return;
    if (!result) {
      peer.close();
      return;
    }
    this.cancelAttempt = undefined;
    const refused = this.options.refuse(result.connection);
    if (refused) {
      this.lose(refused);
      return;
    }
    this.reconnecting = false;
    clearTimeout(this.giveUp);
    this.connected(result.connection);
    this.options.onChange({ connection: result.connection, reconnecting: false });
    this.transport?.attach(result.transport, true);
    if (this.options.role === "sender") void this.openLanes();
  }

  private connected(connection: ConnectionType): void {
    this.connection = connection;
    if (!connection.startsWith("relay")) return;
    this.relayedFrom = this.options.progress().done;
    this.refresh ??= setInterval(
      () => this.options.client.send({ t: "refresh-ice" }),
      ICE_REFRESH_MS,
    );
  }

  private settleRelayed(): void {
    this.relayedBefore = this.relayedBytes();
    this.relayedFrom = null;
  }

  /** New relay credentials: the old ones may have expired. Goes on with the old if none come. */
  private async freshIce(): Promise<void> {
    const arrived = new Promise<void>((resolve) => {
      this.gotIce = resolve;
    });
    this.options.client.send({ t: "refresh-ice" });
    await Promise.race([arrived, wait(FRESH_ICE_MS)]);
    this.gotIce = undefined;
  }

  private lose(code: ErrorCode): void {
    if (this.closed) return;
    this.close();
    this.options.onLost(code);
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
