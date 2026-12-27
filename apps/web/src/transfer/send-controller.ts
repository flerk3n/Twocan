import {
  codePassword,
  formatCode,
  formatLink,
  generateCodeWords,
  generateLinkSecret,
  type SasEmoji,
  sasEmoji,
} from "@twocan/crypto";
import { isFinished, runHandshake, SenderSession, type SendFile } from "@twocan/engine";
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
      share: Share;
      sas: SasEmoji[];
      connection: ConnectionType;
      session: SenderSession;
      diagnostics: Diagnostics;
    }
  | { kind: "error"; code: ErrorCode };

/** Relay credentials last 1 hour; refresh well before. */
const ICE_REFRESH_MS = 45 * 60_000;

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
  private peer?: Peer;
  private link?: SignalLinkAdapter;
  private readonly pendingSignals: string[] = [];
  private readonly joins: string[] = [];
  private wakeJoin?: () => void;
  private failure?: (e: TwocanError) => void;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private diagnostics?: Diagnostics;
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
      this.peer?.updateIce(fresh);
    };
    const peer = new Peer("sender", ice, result.signaling);
    this.peer = peer;
    const { transport, connection } = await Promise.race([peer.ready, stopped]);

    const files = this.files();
    const session = new SenderSession({ transport, secrets: result.secrets, files });
    const diagnostics = new Diagnostics();
    this.diagnostics = diagnostics;
    diagnostics.start({
      role: "sender",
      connection,
      peer,
      store: session.store,
      sink: () => session.peerSink ?? null,
      sender: () => session.flow(),
    });
    this.state.set({ kind: "active", share, sas, connection, session, diagnostics });
    const started = performance.now();
    const done = session.run();
    const total = files.reduce((n, f) => n + f.size, 0);
    // While the receiver reads the offer, so they are ready when it accepts.
    void peer.openLanes(total);
    if (connection.startsWith("relay")) {
      if (!share.relay.available || total > share.relay.transferLimit)
        session.abort("E_RELAY_TOO_LARGE");
      this.refreshTimer = setInterval(() => client.send({ t: "refresh-ice" }), ICE_REFRESH_MS);
    }
    await done;
    diagnostics.stop();
    const tier = browserCapabilities().tier;
    client.send({
      t: "report",
      report: buildReport({
        role: "sender",
        phase: session.store.phase,
        snapshot: session.store.getSnapshot(),
        connection,
        tier: tier === "unsupported" ? "full" : tier,
        durationMs: performance.now() - started,
      }),
    });
    client.send({ t: "close" });
    this.stop();
  }

  private onIce?: (ice: Extract<ServerMessage, { t: "ice" }>["ice"]) => void;
  private abortHandshake?: () => void;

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
        this.onIce?.(m.ice);
        return;
      case "peer-left": {
        // Before the handshake finishes, the receiver leaving just reopens the room.
        if (this.state.get().kind === "verifying") this.abortHandshake?.();
        return;
      }
      case "room-closed":
        if (this.state.get().kind !== "active")
          this.failure?.(new TwocanError(closedReasonCode(m.reason)));
        return;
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
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.diagnostics?.stop();
    this.link?.dispose();
    const s = this.state.get();
    // Give a final cancel or error message a moment to leave before closing the channels.
    const peer = this.peer;
    if (s.kind === "active") setTimeout(() => peer?.close(), 1000);
    else peer?.close();
    this.client?.close();
  }
}
