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
import { Peer } from "../net/peer.ts";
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

const ICE_REFRESH_MS = 45 * 60_000;

/** Drives one receive: join → handshake → WebRTC → offer → accept → engine. */
export class ReceiveController {
  readonly state = new Observable<ReceiveState>({ kind: "joining" });
  private client?: SignalClient;
  private peer?: Peer;
  private link?: SignalLinkAdapter;
  private readonly pendingSignals: string[] = [];
  private failure?: (e: TwocanError) => void;
  private refreshTimer?: ReturnType<typeof setInterval>;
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
      this.state.set({ ...s, kind: "active", staging });
      await s.session.accept(staging.sinks());
      return;
    }
    this.state.set({ ...s, kind: "choosing" });
    let target: Awaited<ReturnType<typeof pickSaveTarget>>;
    try {
      target = await pickSaveTarget(s.offer.files);
    } catch {
      // Dismissed the dialog: back to the offer, nothing sent.
      this.state.set({ ...s, kind: "offer" });
      return;
    }
    this.started = performance.now();
    this.state.set({ ...s, kind: "active" });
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
      this.peer?.updateIce(fresh);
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

    const peer = new Peer("receiver", ice, result.signaling);
    this.peer = peer;
    const { transport, connection } = await Promise.race([peer.ready, stopped]);
    const tier = browserCapabilities().tier;
    const mode: SaveMode = tier === "full" ? "disk" : "staged";
    const session = new ReceiverSession({
      transport,
      secrets: result.secrets,
      sinkKind: mode === "disk" ? "directory" : "opfs",
    });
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
      relay,
      session,
      offer,
      mode,
      room,
      staging: null,
      diagnostics,
    });
    if (relayed)
      this.refreshTimer = setInterval(() => client.send({ t: "refresh-ice" }), ICE_REFRESH_MS);
    if (blocked) session.abort(blocked);

    await session.done();
    diagnostics.stop();
    client.send({
      t: "report",
      report: buildReport({
        role: "receiver",
        phase: session.store.phase,
        snapshot: session.store.getSnapshot(),
        connection,
        tier: tier === "unsupported" ? "full" : tier,
        durationMs: this.started ? performance.now() - this.started : 0,
      }),
    });
    this.stop();
  }

  private onIce?: (ice: Extract<ServerMessage, { t: "ice" }>["ice"]) => void;

  private dispatch(m: ServerMessage): void {
    switch (m.t) {
      case "signal":
        if (this.link) this.link.deliver(m.payload);
        else if (this.pendingSignals.length < 64) this.pendingSignals.push(m.payload);
        return;
      case "ice":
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
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.diagnostics?.stop();
    this.link?.dispose();
    const peer = this.peer;
    if ("session" in this.state.get()) setTimeout(() => peer?.close(), 1000);
    else peer?.close();
    this.client?.close();
  }
}
