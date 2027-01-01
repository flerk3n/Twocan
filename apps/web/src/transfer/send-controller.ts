import {
  type BatchSecrets,
  codePassword,
  deriveBatchSecrets,
  formatCode,
  formatLink,
  generateCodeWords,
  generateLinkSecret,
  type SasEmoji,
  type SessionSecrets,
  sasEmoji,
} from "@twocan/crypto";
import {
  BatchedTransport,
  isFinished,
  type PeerTransport,
  runHandshake,
  SenderSession,
  type SendFile,
} from "@twocan/engine";
import {
  type ConnectionType,
  type ErrorCode,
  type RelayStatus,
  type ServerMessage,
  TwocanError,
} from "@twocan/protocol";
import { browserCapabilities } from "../lib/capabilities.ts";
import { Connection } from "../net/connection.ts";
import { SignalClient } from "../net/signal-client.ts";
import { browserToken } from "./browser-token.ts";
import { Diagnostics } from "./diagnostics.ts";
import { Observable } from "./observable.ts";
import { buildReport } from "./report.ts";
import { SignalLinkAdapter } from "./signal-link.ts";

export type Share = {
  link: string;
  code: string;
  expiresAt: number;
  relay: RelayStatus;
};

export type SendState =
  | { kind: "creating" }
  /** Link and code are ready; nobody has joined, or the last attempt used a wrong code. */
  | { kind: "waiting"; share: Share; wrongCodes: number; intruders: number }
  | { kind: "verifying"; share: Share }
  | { kind: "connecting"; share: Share; sas: SasEmoji[] }
  | {
      kind: "active";
      /** Counts the batches sent to this person, from 0. */
      batch: number;
      share: Share;
      sas: SasEmoji[];
      connection: ConnectionType;
      /** The connection was lost and is being set up again. */
      reconnecting: boolean;
      /** This batch is through and the receiver is still there, so more can follow. */
      linked: boolean;
      session: SenderSession;
      diagnostics: Diagnostics;
    }
  | { kind: "error"; code: ErrorCode };

/** Longest to wait, at the end, for the receiver to have the last messages. */
const LAST_WORDS_MS = 5_000;
/** How long the connection is kept after a batch, in case there is more to send. */
const IDLE_MS = 30 * 60_000;

/** What all batches to one receiver share. */
type Live = {
  client: SignalClient;
  link: Connection;
  share: Share;
  sas: SasEmoji[];
  secrets: SessionSecrets;
  /** Kind of connection at the start. */
  first: ConnectionType;
  relay(): RelayStatus;
  /** The transport for the next batch. */
  transport(): PeerTransport;
  /** Whether another batch can follow. */
  takesMore(): boolean;
};

const sizeOf = (files: readonly SendFile[]) => files.reduce((n, f) => n + f.size, 0);

const closedReasonCode = (reason: string): ErrorCode =>
  reason === "expired"
    ? "E_ROOM_EXPIRED"
    : reason === "too-many-failures"
      ? "E_TOO_MANY_ATTEMPTS"
      : reason === "cancelled"
        ? "E_CANCELLED"
        : "E_PEER_LEFT";

/**
 * Drives one send: room → share → handshake (rejecting wrong codes)
 * → WebRTC → engine. Files are read when the receiver connects, so the sender can still add
 * or remove files while waiting.
 */
export class SendController {
  readonly state = new Observable<SendState>({ kind: "creating" });
  private client?: SignalClient;
  private connection?: Connection;
  private link?: SignalLinkAdapter;
  private readonly pendingSignals: string[] = [];
  private readonly joins: string[] = [];
  private wakeJoin?: () => void;
  private failure?: (e: TwocanError) => void;
  private diagnostics?: Diagnostics;
  private session?: SenderSession;
  /** File bytes sent in earlier batches. */
  private doneBefore = 0;
  private next?: (files: readonly SendFile[]) => void;
  private idle?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private intruders = 0;

  constructor(private readonly files: () => readonly SendFile[]) {}

  async start(): Promise<void> {
    try {
      await this.run();
    } catch (error) {
      this.fail(error instanceof TwocanError ? error.code : "E_INTERNAL");
    }
  }

  /** Stops everything and invalidates the link. */
  cancel(): void {
    if (this.stopped) return;
    const s = this.state.get();
    if (s.kind === "active" && !isFinished(s.session.store.phase)) s.session.cancel();
    this.client?.send({ t: "close" });
    this.stop();
    if (s.kind !== "active") this.state.set({ kind: "error", code: "E_CANCELLED" });
  }

  private async run(): Promise<void> {
    const client = await SignalClient.connect("");
    this.client = client;
    const stopped = new Promise<never>((_, reject) => {
      this.failure = reject;
    });
    stopped.catch(() => {});
    client.on((m) => this.dispatch(m));
    client.onClose(() => {
      if (this.state.get().kind !== "active") this.failure?.(new TwocanError("E_SIGNAL_LOST"));
    });

    client.send({ t: "create", browserToken: browserToken() });
    const created = await Promise.race([client.waitFor("created"), stopped]);
    const secret = generateLinkSecret();
    const words = generateCodeWords();
    const share: Share = {
      link: formatLink(location.origin, { roomId: created.roomId, secret }),
      code: formatCode(created.nameplate, words),
      expiresAt: created.expiresAt,
      relay: created.relay,
    };
    let ice = created.ice;
    let wrongCodes = 0;
    this.state.set({ kind: "waiting", share, wrongCodes, intruders: 0 });

    let result: Awaited<ReturnType<typeof runHandshake>>;
    for (;;) {
      const sid = await Promise.race([this.nextJoin(), stopped]);
      this.state.set({ kind: "verifying", share });
      const receiverLeft = new Promise<never>((_, reject) => {
        this.abortHandshake = () => reject(new TwocanError("E_PEER_LEFT"));
      });
      const link = new SignalLinkAdapter(client);
      this.link = link;
      for (const p of this.pendingSignals.splice(0)) link.deliver(p);
      try {
        result = await Promise.race([
          runHandshake({
            role: "sender",
            password: { link: secret, code: codePassword(words) },
            roomId: created.roomId,
            sid,
            link,
          }),
          stopped,
          receiverLeft,
        ]);
        break;
      } catch (error) {
        link.dispose();
        this.link = undefined;
        this.abortHandshake = undefined;
        // The receiver closed its tab before confirming: just wait for the next one.
        if (error instanceof TwocanError && error.code === "E_PEER_LEFT" && !this.stopped) {
          this.state.set({ kind: "waiting", share, wrongCodes, intruders: this.intruders });
          continue;
        }
        if (!(error instanceof TwocanError) || error.code !== "E_BAD_CODE") throw error;
        client.send({ t: "reject", reason: "bad-key" });
        wrongCodes++;
        this.state.set({ kind: "waiting", share, wrongCodes, intruders: this.intruders });
      }
    }

    this.abortHandshake = undefined;
    client.send({ t: "confirmed" });
    const sas = sasEmoji(result.secrets.sas);
    this.state.set({ kind: "connecting", share, sas });
    this.onIce = (fresh) => {
      ice = fresh;
      this.connection?.updateIce(fresh);
    };
    let relay = share.relay;
    this.onRelay = (status) => {
      relay = status;
    };
    const firstFiles = this.files();
    const progress = () => {
      const s = this.session?.store.getSnapshot();
      return s
        ? { done: this.doneBefore + s.doneBytes, left: s.selectedBytes - s.doneBytes }
        : { done: 0, left: sizeOf(firstFiles) };
    };
    const connection = new Connection({
      role: "sender",
      signaling: result.signaling,
      client,
      room: { roomId: created.roomId, token: created.token },
      ice,
      progress,
      refuse: (kind) =>
        kind.startsWith("relay") && (!relay.available || progress().left > relay.transferLimit)
          ? "E_RELAY_TOO_LARGE"
          : null,
      onChange: (change) => {
        const s = this.state.get();
        if (s.kind === "active") this.state.set({ ...s, ...change });
      },
      onLost: (code) => this.lost(code),
    });
    this.connection = connection;
    addEventListener("pagehide", this.leave);
    const ready = await Promise.race([connection.ready, stopped]);
    const batches = connection.takesMore ? new BatchedTransport(ready.transport) : null;
    await this.sendBatch(
      {
        client,
        link: connection,
        share,
        sas,
        secrets: result.secrets,
        first: ready.connection,
        relay: () => relay,
        transport: () => batches?.next() ?? ready.transport,
        takesMore: () => batches !== null && connection.takesMore,
      },
      0,
      firstFiles,
      result.secrets,
    );
  }

  /**
   * Sends more files to the same person, over the connection that is already there. Only while
   * the state says `linked`. The new session is in the state when this returns.
   */
  sendMore(files: readonly SendFile[]): void {
    const go = this.next;
    this.next = undefined;
    clearTimeout(this.idle);
    go?.(files);
  }

  /** Runs one batch. Everything up to the new state happens at once, before the first `await`. */
  private async sendBatch(
    live: Live,
    batch: number,
    files: readonly SendFile[],
    secrets: BatchSecrets,
  ): Promise<void> {
    const { client, link, share, sas } = live;
    this.doneBefore += this.session?.store.getSnapshot().doneBytes ?? 0;
    const session = new SenderSession({ transport: live.transport(), secrets, files });
    this.session = session;
    const now = this.state.get();
    const connection = now.kind === "active" ? now.connection : live.first;
    const diagnostics = new Diagnostics();
    this.diagnostics = diagnostics;
    diagnostics.start({
      role: "sender",
      connection,
      peer: link,
      store: session.store,
      sink: () => session.peerSink ?? null,
      sender: () => session.flow(),
    });
    this.state.set({
      kind: "active",
      batch,
      share,
      sas,
      connection,
      reconnecting: now.kind === "active" && now.reconnecting,
      linked: false,
      session,
      diagnostics,
    });
    const started = performance.now();
    const done = session.run();
    // While the receiver reads the offer, so they are ready when it accepts.
    void link.openLanes();
    const relay = live.relay();
    const room = relay.transferLimit - link.relayedBytes();
    if (connection.startsWith("relay") && (!relay.available || sizeOf(files) > room))
      session.abort("E_RELAY_TOO_LARGE");
    await done;
    diagnostics.stop();
    const completed = session.store.phase.kind === "completed";
    const nextSecrets =
      completed && live.takesMore() ? await deriveBatchSecrets(live.secrets, batch + 1) : null;
    const tier = browserCapabilities().tier;
    client.send({
      t: "report",
      report: buildReport({
        role: "sender",
        phase: session.store.phase,
        snapshot: session.store.getSnapshot(),
        connection: this.lastConnection(connection),
        relayedBytes: link.relayedBytes(),
        tier: tier === "unsupported" ? "full" : tier,
        durationMs: performance.now() - started,
      }),
    });
    if (this.stopped) return;
    const s = this.state.get();
    if (nextSecrets && live.takesMore() && s.kind === "active") {
      this.next = (more) => {
        this.sendBatch(live, batch + 1, more, nextSecrets).catch(() => this.fail("E_INTERNAL"));
      };
      this.idle = setTimeout(() => this.hangUp(), IDLE_MS);
      this.state.set({ ...s, linked: true });
      return;
    }
    // A drop right at the end must not cost the receiver its last message.
    if (completed) await link.delivered(LAST_WORDS_MS);
    this.hangUp();
  }

  /** Ends the connection and the room. What is on screen stays. */
  private hangUp(): void {
    if (this.stopped) return;
    this.client?.send({ t: "close" });
    this.stop();
  }

  /** There is no way back to the receiver. */
  private lost(code: ErrorCode): void {
    const s = this.state.get();
    if (s.kind === "active" && s.linked) this.hangUp();
    else this.session?.abort(code);
  }

  private onIce?: (ice: Extract<ServerMessage, { t: "ice" }>["ice"]) => void;
  private onRelay?: (relay: RelayStatus) => void;
  private abortHandshake?: () => void;

  /** Closing the tab: tells the receiver at once, so it does not wait for this side to return. */
  private readonly leave = () => this.client?.send({ t: "close" });

  private lastConnection(first: ConnectionType): ConnectionType {
    const s = this.state.get();
    return s.kind === "active" ? s.connection : first;
  }

  private dispatch(m: ServerMessage): void {
    switch (m.t) {
      case "peer-joined":
        this.joins.push(m.sid);
        this.wakeJoin?.();
        return;
      case "signal":
        if (this.link) this.link.deliver(m.payload);
        else if (this.pendingSignals.length < 64) this.pendingSignals.push(m.payload);
        return;
      case "intruder": {
        this.intruders++;
        const s = this.state.get();
        if (s.kind === "waiting") this.state.set({ ...s, intruders: this.intruders });
        return;
      }
      case "ice":
        this.onRelay?.(m.relay);
        this.onIce?.(m.ice);
        return;
      case "peer-left": {
        // Before the handshake finishes, the receiver leaving just reopens the room.
        if (this.state.get().kind === "verifying") this.abortHandshake?.();
        return;
      }
      case "room-closed": {
        const s = this.state.get();
        if (s.kind !== "active") this.failure?.(new TwocanError(closedReasonCode(m.reason)));
        this.connection?.roomClosed(m.reason === "cancelled");
        if (s.kind === "active" && s.linked) this.stop();
        return;
      }
      case "error":
        if (this.state.get().kind !== "active") this.failure?.(new TwocanError(m.code));
        return;
      case "created":
      case "joined":
      case "rejoined":
      case "peer-back":
      case "pong":
        return;
    }
  }

  private nextJoin(): Promise<string> {
    const sid = this.joins.shift();
    if (sid) return Promise.resolve(sid);
    return new Promise((resolve) => {
      this.wakeJoin = () => {
        const next = this.joins.shift();
        if (next) {
          this.wakeJoin = undefined;
          resolve(next);
        }
      };
    });
  }

  private fail(code: ErrorCode): void {
    if (this.stopped) return;
    const s = this.state.get();
    this.stop();
    if (s.kind === "active") {
      if (!isFinished(s.session.store.phase)) s.session.abort(code);
      return;
    }
    this.state.set({ kind: "error", code });
  }

  private stop(): void {
    this.stopped = true;
    this.next = undefined;
    clearTimeout(this.idle);
    removeEventListener("pagehide", this.leave);
    this.diagnostics?.stop();
    this.link?.dispose();
    const s = this.state.get();
    if (s.kind === "active" && s.linked) this.state.set({ ...s, linked: false });
    // Give a final cancel or error message a moment to leave before closing the channels.
    const connection = this.connection;
    if (s.kind === "active") setTimeout(() => connection?.close(), 1000);
    else connection?.close();
    this.client?.close();
  }
}
