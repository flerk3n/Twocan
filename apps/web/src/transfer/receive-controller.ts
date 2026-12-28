import { codePassword, type SasEmoji, sasEmoji } from "@twocan/crypto";
import { isFinished, type Offer, ReceiverSession, runHandshake } from "@twocan/engine";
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

type Connected = {
  sas: SasEmoji[];
  connection: ConnectionType;
  /** The connection was lost and is being set up again. */
  reconnecting: boolean;
  relay: RelayStatus;
  session: ReceiverSession;
  offer: Offer;
  mode: SaveMode;
  /** Staged mode: bytes this browser can still store, if it says. */
  room: number | null;
  /** Staged mode, once accepted: where the files are. */
  staging: StagingArea | null;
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

/** Drives one receive: join → handshake → WebRTC → offer → accept → engine. */
export class ReceiveController {
  readonly state = new Observable<ReceiveState>({ kind: "joining" });
  private client?: SignalClient;
  private connection?: Connection;
  private link?: SignalLinkAdapter;
  private readonly pendingSignals: string[] = [];
  private failure?: (e: TwocanError) => void;
  private started = 0;
  private staging?: StagingArea;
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
      this.staging = staging;
      this.started = performance.now();
      this.state.set({ ...s, ...this.path(), kind: "active", staging });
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
    this.started = performance.now();
    this.state.set({ ...s, ...this.path(), kind: "active" });
    await s.session.accept(diskSinks(target));
  }

  async decline(): Promise<void> {
    const s = this.state.get();
    if (s.kind === "offer") await s.session.decline();
  }

  cancel(): void {
    if (!this.running || this.stopped) return;
    const s = this.state.get();
    if ("session" in s && !isFinished(s.session.store.phase)) s.session.cancel();
    else if (!("session" in s)) this.state.set({ kind: "error", code: "E_CANCELLED" });
    this.stop();
  }

  /** Leaving the page: lets a later visit delete staged files (downloads may still be reading them). */
  dispose(): void {
    this.cancel();
    this.staging?.release();
    this.staging = undefined;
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

    let active: ReceiverSession | undefined;
    let relayStatus = joined.relay;
    this.onRelay = (status) => {
      relayStatus = status;
    };
    const progress = () => {
      const s = active?.store.getSnapshot();
      return { done: s?.doneBytes ?? 0, left: s ? s.selectedBytes - s.doneBytes : 0 };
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
        if (!relayStatus.available) return "E_RELAY_QUOTA";
        return progress().left > relayStatus.transferLimit ? "E_RELAY_TOO_LARGE" : null;
      },
      onChange: (change) => {
        const s = this.state.get();
        if ("session" in s) this.state.set({ ...s, ...change });
      },
      onLost: (code) => active?.abort(code),
    });
    this.connection = peer;
    addEventListener("pagehide", this.leave);
    const { transport, connection } = await Promise.race([peer.ready, stopped]);
    const tier = browserCapabilities().tier;
    const mode: SaveMode = tier === "full" ? "disk" : "staged";
    const session = new ReceiverSession({
      transport,
      secrets: result.secrets,
      sinkKind: mode === "disk" ? "directory" : "opfs",
    });
    active = session;
    const diagnostics = new Diagnostics();
    this.diagnostics = diagnostics;
    diagnostics.start({
      role: "receiver",
      connection,
      peer,
      store: session.store,
      sink: () => (mode === "disk" ? "disk" : "browser-storage"),
      receiver: () => session.flow(),
    });
    const offer = await Promise.race([session.start(), stopped]);
    const relay = joined.relay;
    const relayed = connection.startsWith("relay");
    const blocked: ErrorCode | null =
      relayed && (!relay.available || offer.totalBytes > relay.transferLimit)
        ? relay.available
          ? "E_RELAY_TOO_LARGE"
          : "E_RELAY_QUOTA"
        : null;
    const room = mode === "staged" ? await storageRoom() : null;
    this.state.set({
      kind: "offer",
      blocked,
      sas,
      connection,
      reconnecting: false,
      relay,
      session,
      offer,
      mode,
      room,
      staging: null,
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
    // Unless all is done, the sender should not wait for this side to return.
    if (session.store.phase.kind !== "completed") this.leave();
    this.stop();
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
    if ("session" in this.state.get()) setTimeout(() => connection?.close(), 1000);
    else connection?.close();
    this.client?.close();
  }
}
