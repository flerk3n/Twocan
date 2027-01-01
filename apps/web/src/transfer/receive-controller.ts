import {
  type BatchSecrets,
  codePassword,
  deriveBatchSecrets,
  type SasEmoji,
  sasEmoji,
} from "@twocan/crypto";
import {
  BatchedTransport,
  isFinished,
  type Offer,
  type PeerTransport,
  ReceiverSession,
  runHandshake,
  type SinkFactory,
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
import { diskSinks, pickSaveTarget } from "../storage/files.ts";
import { ensureSpace, StagingArea, storageRoom } from "../storage/staging.ts";
import { browserToken } from "./browser-token.ts";
import { Diagnostics } from "./diagnostics.ts";
import { Observable } from "./observable.ts";
import { buildReport } from "./report.ts";
import { SignalLinkAdapter } from "./signal-link.ts";

export type ReceiveTarget =
  | { kind: "link"; roomId: string; secret: Uint8Array }
  | { kind: "code"; nameplate: number; words: readonly string[] };

/**
 * `disk`: the save dialog writes straight to disk. `staged`: files are kept in browser storage
 * while they arrive and saved as downloads at the end (browsers without the save dialog).
 */
export type SaveMode = "disk" | "staged";

/** A batch kept in browser storage, for the user to save. */
export type StagedBatch = {
  batch: number;
  staging: StagingArea;
  session: ReceiverSession;
  offer: Offer;
  /** Files the user has saved. */
  saved: Observable<ReadonlySet<number>>;
};

type Connected = {
  /** Counts the batches from this person, from 0. */
  batch: number;
  sas: SasEmoji[];
  connection: ConnectionType;
  /** The connection was lost and is being set up again. */
  reconnecting: boolean;
  /** This batch is through and the sender is still there, so more can follow. */
  linked: boolean;
  relay: RelayStatus;
  session: ReceiverSession;
  offer: Offer;
  mode: SaveMode;
  /** Staged mode: bytes this browser can still store, if it says. */
  room: number | null;
  /** Staged mode, once accepted: where the files are. */
  staged: StagedBatch | null;
  /** Staged mode: batches from before this one, newest first. They can still be saved. */
  earlier: readonly StagedBatch[];
  diagnostics: Diagnostics;
};

export type ReceiveState =
  | { kind: "joining" }
  | { kind: "verifying" }
  | { kind: "connecting"; sas: SasEmoji[] }
  /** The offer is on screen; nothing is downloaded until the user accepts. */
  | ({ kind: "offer"; blocked: ErrorCode | null } & Connected)
  | ({ kind: "choosing" } & Connected)
  | ({ kind: "active" } & Connected)
  | { kind: "error"; code: ErrorCode };

/** What all batches from one sender share. */
type Live = {
  client: SignalClient;
  peer: Connection;
  sas: SasEmoji[];
  /** Kind of connection at the start. */
  first: ConnectionType;
  relay(): RelayStatus;
  /** The transport for the next batch. */
  transport(): PeerTransport;
  /** Whether another batch can follow. */
  takesMore(): boolean;
  stopped: Promise<never>;
};

/** Drives one receive: join → handshake → WebRTC → offer → accept → engine. */
export class ReceiveController {
  readonly state = new Observable<ReceiveState>({ kind: "joining" });
  private client?: SignalClient;
  private connection?: Connection;
  private link?: SignalLinkAdapter;
  private readonly pendingSignals: string[] = [];
  private failure?: (e: TwocanError) => void;
  private started = 0;
  /** The running session. Between batches, the one waiting for the next offer. */
  private session?: ReceiverSession;
  /** File bytes received in earlier batches. */
  private doneBefore = 0;
  private readonly stagings: StagingArea[] = [];
  private diagnostics?: Diagnostics;
  private stopped = false;
  private running = false;

  constructor(private readonly target: ReceiveTarget) {}

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.run();
    } catch (error) {
      this.fail(error instanceof TwocanError ? error.code : "E_INTERNAL");
    }
  }

  /** Opens the save dialog (or prepares browser storage), then starts the transfer. */
  async accept(): Promise<void> {
    const s = this.state.get();
    if (s.kind !== "offer" || s.blocked) return;
    if (s.mode === "staged") {
      this.state.set({ ...s, kind: "choosing" });
      if (!(await ensureSpace(s.offer.totalBytes))) {
        s.session.abort("E_QUOTA_TOO_SMALL");
        return;
      }
      let staging: StagingArea;
      try {
        staging = await StagingArea.open();
      } catch {
        // No usable browser storage (some private windows): this browser can't receive here.
        s.session.abort("E_UNSUPPORTED_BROWSER");
        return;
      }
      this.stagings.push(staging);
      this.started = performance.now();
      const { batch, session, offer } = s;
      const saved = new Observable<ReadonlySet<number>>(new Set());
      const staged = { batch, staging, session, offer, saved };
      this.state.set({ ...s, ...this.path(), kind: "active", staged });
      await s.session.accept(staging.sinks());
      return;
    }
    this.state.set({ ...s, kind: "choosing" });
    let target: Awaited<ReturnType<typeof pickSaveTarget>>;
    try {
      target = await pickSaveTarget(s.offer.files);
    } catch {
      // Dismissed the dialog: back to the offer, nothing sent.
      this.state.set({ ...s, ...this.path(), kind: "offer" });
      return;
    }
    let sinks: SinkFactory;
    try {
      sinks = await diskSinks(target, s.offer.files);
    } catch {
      s.session.abort("E_WRITE_FAILED");
      return;
    }
    this.started = performance.now();
    this.state.set({ ...s, ...this.path(), kind: "active" });
    await s.session.accept(sinks);
  }

  async decline(): Promise<void> {
    const s = this.state.get();
    if (s.kind === "offer") await s.session.decline();
  }

  cancel(): void {
    if (!this.running || this.stopped) return;
    const s = this.state.get();
    if ("session" in s && s.linked) this.leave();
    else if ("session" in s && !isFinished(s.session.store.phase)) s.session.cancel();
    else if (!("session" in s)) this.state.set({ kind: "error", code: "E_CANCELLED" });
    this.stop();
  }

  /** Leaving the page: lets a later visit delete staged files (downloads may still be reading them). */
  dispose(): void {
    this.cancel();
    for (const staging of this.stagings.splice(0)) staging.release();
  }

  /** Between batches. */
  private get waiting(): boolean {
    const s = this.state.get();
    return "session" in s && s.linked;
  }

  /** The connection may have changed while a dialog was open. */
  private path(): { connection?: ConnectionType; reconnecting?: boolean } {
    const s = this.state.get();
    return "session" in s ? { connection: s.connection, reconnecting: s.reconnecting } : {};
  }

  private async run(): Promise<void> {
    const t = this.target;
    const client = await SignalClient.connect(
      t.kind === "link" ? `?room=${t.roomId}` : `?code=${t.nameplate}`,
    );
    this.client = client;
    const stopped = new Promise<never>((_, reject) => {
      this.failure = reject;
    });
    stopped.catch(() => {});
    client.on((m) => this.dispatch(m));
    client.onClose(() => {
      if (!("session" in this.state.get())) this.failure?.(new TwocanError("E_SIGNAL_LOST"));
    });

    const token = browserToken();
    if (t.kind === "link") client.send({ t: "join", roomId: t.roomId, browserToken: token });
    else client.send({ t: "join-code", nameplate: t.nameplate, browserToken: token });
    const joined = await Promise.race([client.waitFor("joined"), stopped]);
    let ice = joined.ice;
    this.onIce = (fresh) => {
      ice = fresh;
      this.connection?.updateIce(fresh);
    };

    this.state.set({ kind: "verifying" });
    const link = new SignalLinkAdapter(client);
    this.link = link;
    for (const p of this.pendingSignals.splice(0)) link.deliver(p);
    const result = await Promise.race([
      runHandshake({
        role: "receiver",
        password:
          t.kind === "link"
            ? { mode: "link", value: t.secret }
            : { mode: "code", value: codePassword(t.words) },
        roomId: joined.roomId,
        sid: joined.sid,
        link,
      }),
      stopped,
    ]);
    const sas = sasEmoji(result.secrets.sas);
    this.state.set({ kind: "connecting", sas });

    let relay = joined.relay;
    this.onRelay = (status) => {
      relay = status;
    };
    const progress = () => {
      const s = this.session?.store.getSnapshot();
      return {
        done: this.doneBefore + (s?.doneBytes ?? 0),
        left: s ? s.selectedBytes - s.doneBytes : 0,
      };
    };
    const peer = new Connection({
      role: "receiver",
      signaling: result.signaling,
      client,
      room: { roomId: joined.roomId, token: joined.token },
      ice,
      progress,
      refuse: (kind) => {
        if (!kind.startsWith("relay")) return null;
        if (!relay.available) return "E_RELAY_QUOTA";
        return progress().left > relay.transferLimit ? "E_RELAY_TOO_LARGE" : null;
      },
      onChange: (change) => {
        const s = this.state.get();
        if ("session" in s) this.state.set({ ...s, ...change });
      },
      onLost: (code) => this.session?.abort(code),
    });
    this.connection = peer;
    addEventListener("pagehide", this.leave);
    const ready = await Promise.race([peer.ready, stopped]);
    const batches = peer.takesMore ? new BatchedTransport(ready.transport) : null;
    const live: Live = {
      client,
      peer,
      sas,
      first: ready.connection,
      relay: () => relay,
      transport: () => batches?.next() ?? ready.transport,
      takesMore: () => batches !== null && peer.takesMore,
      stopped,
    };
    for (let batch = 0; ; batch++) {
      const secrets = await deriveBatchSecrets(result.secrets, batch);
      if (this.stopped || !(await this.receiveBatch(live, batch, secrets))) break;
    }
    this.stop();
  }

  /** Runs one batch, from waiting for its offer to its end. Resolves with whether more can follow. */
  private async receiveBatch(live: Live, batch: number, secrets: BatchSecrets): Promise<boolean> {
    const { client, peer } = live;
    const tier = browserCapabilities().tier;
    const mode: SaveMode = tier === "full" ? "disk" : "staged";
    this.doneBefore += this.session?.store.getSnapshot().doneBytes ?? 0;
    const session = new ReceiverSession({
      transport: live.transport(),
      secrets,
      sinkKind: mode === "disk" ? "directory" : "opfs",
    });
    this.session = session;
    this.started = 0;
    const before = this.state.get();
    const earlier = "session" in before ? before : null;
    if (earlier) this.state.set({ ...earlier, linked: true });
    const diagnostics = new Diagnostics();
    const sample = () =>
      diagnostics.start({
        role: "receiver",
        connection: this.path().connection ?? live.first,
        peer,
        store: session.store,
        sink: () => (mode === "disk" ? "disk" : "browser-storage"),
        receiver: () => session.flow(),
      });
    if (!earlier) {
      this.diagnostics = diagnostics;
      sample();
    }
    let offer: Offer;
    try {
      offer = await Promise.race([session.start(), live.stopped]);
    } catch (error) {
      // Nothing more came. The files that did are still on screen.
      if (earlier) return false;
      throw error;
    }
    if (earlier) {
      this.diagnostics = diagnostics;
      sample();
    }
    const connection = this.path().connection ?? live.first;
    const relay = live.relay();
    const room = mode === "staged" ? await storageRoom() : null;
    const blocked: ErrorCode | null = !connection.startsWith("relay")
      ? null
      : !relay.available
        ? "E_RELAY_QUOTA"
        : offer.totalBytes > relay.transferLimit - peer.relayedBytes()
          ? "E_RELAY_TOO_LARGE"
          : null;
    this.state.set({
      kind: "offer",
      batch,
      blocked,
      sas: live.sas,
      connection,
      reconnecting: this.path().reconnecting ?? false,
      linked: false,
      relay,
      session,
      offer,
      mode,
      room,
      staged: null,
      earlier: earlier ? [...(earlier.staged ? [earlier.staged] : []), ...earlier.earlier] : [],
      diagnostics,
    });
    if (blocked) session.abort(blocked);

    await session.done();
    diagnostics.stop();
    client.send({
      t: "report",
      report: buildReport({
        role: "receiver",
        phase: session.store.phase,
        snapshot: session.store.getSnapshot(),
        connection: this.path().connection ?? connection,
        relayedBytes: peer.relayedBytes(),
        tier: tier === "unsupported" ? "full" : tier,
        durationMs: this.started ? performance.now() - this.started : 0,
      }),
    });
    if (session.store.phase.kind === "completed") return live.takesMore();
    // The sender should not wait for this side to return.
    this.leave();
    return false;
  }

  /** Closing the tab, or giving up: tells the sender at once. */
  private readonly leave = () => this.client?.send({ t: "close" });

  private onRelay?: (relay: RelayStatus) => void;
  private onIce?: (ice: Extract<ServerMessage, { t: "ice" }>["ice"]) => void;

  private dispatch(m: ServerMessage): void {
    switch (m.t) {
      case "signal":
        if (this.link) this.link.deliver(m.payload);
        else if (this.pendingSignals.length < 64) this.pendingSignals.push(m.payload);
        return;
      case "ice":
        this.onRelay?.(m.relay);
        this.onIce?.(m.ice);
        return;
      case "error":
        if (!("session" in this.state.get())) this.failure?.(new TwocanError(m.code));
        return;
      case "room-closed":
        if (!("session" in this.state.get())) {
          this.failure?.(
            new TwocanError(m.reason === "expired" ? "E_ROOM_EXPIRED" : "E_PEER_LEFT"),
          );
        }
        this.connection?.roomClosed(m.reason === "cancelled");
        // The sender has nothing more. This ends the wait for another offer.
        if (this.waiting) this.session?.abort("E_PEER_LEFT");
        return;
      case "peer-left":
        if (!("session" in this.state.get())) this.failure?.(new TwocanError("E_PEER_LEFT"));
        return;
      case "created":
      case "joined":
      case "rejoined":
      case "peer-joined":
      case "peer-back":
      case "intruder":
      case "pong":
        return;
    }
  }

  private fail(code: ErrorCode): void {
    if (this.stopped) return;
    const s = this.state.get();
    if ("session" in s) {
      if (!isFinished(s.session.store.phase)) s.session.abort(code);
    } else {
      this.state.set({ kind: "error", code });
    }
    this.stop();
  }

  private stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    removeEventListener("pagehide", this.leave);
    this.diagnostics?.stop();
    this.link?.dispose();
    const connection = this.connection;
    const s = this.state.get();
    if ("session" in s && s.linked) this.state.set({ ...s, linked: false });
    if ("session" in this.state.get()) setTimeout(() => connection?.close(), 1000);
    else connection?.close();
    this.client?.close();
  }
}
