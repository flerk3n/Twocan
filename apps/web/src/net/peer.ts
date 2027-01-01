import {
  DATA_LOW_WATER,
  LaneBundle,
  type PeerTransport,
  type TransportHandlers,
} from "@twocan/engine";
import { type ConnectionType, type IceServer, TwocanError } from "@twocan/protocol";
import { z } from "zod";
import { LaneConnection } from "./lane.ts";
import { laneOverride, MAX_LANES, planLanes } from "./lane-plan.ts";
import {
  addressFamily,
  connectionOf,
  type NatMapping,
  natMapping,
  type PathStats,
  readPath,
  udpServerCount,
} from "./path-stats.ts";

/**
 * WebRTC between the two browsers. Two channels with fixed ids
 * (`negotiated: true`), so neither side waits for `ondatachannel`. Only the sender offers.
 * SDP and ICE travel sealed; the DTLS fingerprints in the SDP are thereby authenticated.
 */

/** Which attempt a message belongs to. Left out for the first, as older versions expect. */
const gen = z.int().min(1).max(1_000_000).optional();

export const peerSignalSchema = z.discriminatedUnion("t", [
  z.strictObject({
    t: z.literal("sdp"),
    type: z.enum(["offer", "answer"]),
    sdp: z.string().max(64 * 1024),
    gen,
  }),
  z.strictObject({
    t: z.literal("ice"),
    candidate: z
      .strictObject({
        candidate: z.string().max(1024),
        sdpMid: z.string().max(64).nullable().optional(),
        sdpMLineIndex: z.int().min(0).max(64).nullable().optional(),
        usernameFragment: z.string().max(256).nullable().optional(),
      })
      .nullable(),
    gen,
  }),
  // Extra connections for the data stream. Older versions ignore these and stay on one.
  z.strictObject({
    t: z.literal("lane"),
    lane: z
      .int()
      .min(1)
      .max(MAX_LANES - 1),
    type: z.enum(["offer", "answer"]),
    sdp: z.string().max(32 * 1024),
    gen,
  }),
  /** This side can continue a transfer over a new connection. */
  z.strictObject({ t: z.literal("resume") }),
  /** This side can take or send more files once a batch is through. */
  z.strictObject({ t: z.literal("more") }),
  /** Receiver to sender: attempt `gen` is gone, please offer again. */
  z.strictObject({ t: z.literal("lost"), gen: z.int().min(0).max(1_000_000) }),
]);
export type PeerSignal = z.infer<typeof peerSignalSchema>;

const CONNECT_TIMEOUT_MS = 30_000;
/** Longest the NAT probe waits for STUN answers. */
const NAT_PROBE_MS = 5000;

export type PeerReady = { transport: PeerTransport; connection: ConnectionType };

/** What this browser learned about its own network while connecting. No addresses. */
export type LocalNetwork = {
  nat: NatMapping;
  /** STUN servers asked by the NAT probe. */
  udpServers: number;
  /** Public candidates gathered. */
  publicCandidates: number;
  /** A public IPv6 candidate was gathered. Browsers may hide local addresses, so false is weak. */
  ipv6: boolean;
  /** Milliseconds from starting WebRTC to both channels open, once connected. */
  connectMs: number | null;
};

export type PeerOptions = {
  relayOnly?: boolean;
  /** Longest from start to open channels. */
  timeoutMs?: number;
  /** Called once if a working connection stays disconnected for `silentMs`. */
  silentMs?: number;
  onSilent?: () => void;
};

/** One WebRTC connection to the other browser, with its extra lanes. */
export class Peer {
  readonly ready: Promise<PeerReady>;
  private readonly pc: RTCPeerConnection;
  private readonly ctrl: RTCDataChannel;
  private readonly data: RTCDataChannel;
  private remoteSet = false;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private closed = false;
  private readonly startedAt = performance.now();
  private connectMs: number | null = null;
  /** Public ports per public address, from gathered candidates. Kept in memory only. */
  private readonly publicPorts = new Map<string, number[]>();
  private publicCandidates = 0;
  private ipv6 = false;
  private udpServers = 0;
  private readonly bundle: LaneBundle;
  private readonly lanes = new Map<number, LaneConnection>();
  private connection: ConnectionType = "none";

  constructor(
    private readonly role: "sender" | "receiver",
    private ice: IceServer[],
    private readonly signal: (message: PeerSignal) => Promise<void>,
    private readonly options: PeerOptions = {},
  ) {
    this.pc = new RTCPeerConnection({
      iceServers: ice as RTCIceServer[],
      iceTransportPolicy: options.relayOnly ? "relay" : "all",
    });
    void this.probeNat(ice);
    this.ctrl = this.pc.createDataChannel("ctrl", { negotiated: true, id: 0, ordered: true });
    this.data = this.pc.createDataChannel("data", { negotiated: true, id: 1, ordered: true });
    for (const ch of [this.ctrl, this.data]) ch.binaryType = "arraybuffer";
    this.data.bufferedAmountLowThreshold = DATA_LOW_WATER;

    this.bundle = new LaneBundle(this.primary());

    this.pc.addEventListener("icecandidate", (e) => {
      const c = e.candidate;
      if (c) this.noteCandidate(c);
      void this.send({
        t: "ice",
        candidate: c
          ? {
              candidate: c.candidate,
              sdpMid: c.sdpMid,
              sdpMLineIndex: c.sdpMLineIndex,
              usernameFragment: c.usernameFragment,
            }
          : null,
      });
    });
    this.watchSilence();
    this.ready = this.connect();
  }

  /** Replaces TURN credentials during a long relayed transfer. */
  updateIce(ice: IceServer[]): void {
    this.ice = ice;
    for (const pc of [this.pc, ...[...this.lanes.values()].map((l) => l.pc)]) {
      if (pc.signalingState === "closed") continue;
      const servers = pc === this.pc ? ice : this.laneIce();
      pc.setConfiguration({ ...pc.getConfiguration(), iceServers: servers as RTCIceServer[] });
    }
  }

  /**
   * Sender only: opens extra connections if this path gains from them. They join the transfer one
   * by one as they open; any that fail are simply not used.
   */
  async openLanes(totalBytes: number): Promise<void> {
    // A later batch uses the ones that are there.
    if (this.lanes.size > 0) return;
    const count = planLanes(await this.pathStats(), totalBytes, laneOverride());
    for (let lane = 1; lane < count && !this.closed; lane++) {
      const conn = new LaneConnection(this.laneIce());
      this.lanes.set(lane, conn);
      void conn
        .offer()
        .then((sdp) => this.send({ t: "lane", lane, type: "offer", sdp }))
        .catch(() => this.dropLane(lane));
      this.joinWhenOpen(lane, conn);
    }
  }

  /** Connections carrying file data now. */
  get laneCount(): number {
    return this.bundle.laneCount;
  }

  private joinWhenOpen(lane: number, conn: LaneConnection): void {
    conn.opened().then(
      (link) => this.bundle.addLane(link),
      () => this.dropLane(lane),
    );
  }

  private dropLane(lane: number): void {
    this.lanes.get(lane)?.close();
    this.lanes.delete(lane);
  }

  /** A direct transfer must not quietly use the relay, so its extra lanes get no relay servers. */
  private laneIce(): IceServer[] {
    if (this.connection !== "direct") return this.ice;
    return this.ice.flatMap((s) => {
      const urls = [s.urls].flat().filter((u) => u.startsWith("stun:"));
      return urls.length > 0 ? [{ urls }] : [];
    });
  }

  /** The current path, for the diagnostics readout. Null once closed. */
  async pathStats(): Promise<PathStats | null> {
    if (this.closed) return null;
    try {
      const path = readPath(await this.pc.getStats());
      // Bytes are for the whole transfer; everything else describes the first connection.
      for (const lane of this.lanes.values()) {
        if (lane.pc.connectionState !== "connected") continue;
        const extra = readPath(await lane.pc.getStats());
        if (extra.wireSent !== null) path.wireSent = (path.wireSent ?? 0) + extra.wireSent;
        if (extra.wireReceived !== null)
          path.wireReceived = (path.wireReceived ?? 0) + extra.wireReceived;
      }
      return path;
    } catch {
      return null;
    }
  }

  localNetwork(): LocalNetwork {
    return {
      nat: natMapping(this.publicPorts, this.udpServers),
      udpServers: this.udpServers,
      publicCandidates: this.publicCandidates,
      ipv6: this.ipv6,
      connectMs: this.connectMs,
    };
  }

  private noteCandidate(c: RTCIceCandidate): void {
    if (c.type !== "host" && addressFamily(c.address) === "IPv6") this.ipv6 = true;
  }

  /**
   * Asks each STUN server which public port it sees, on a separate throwaway connection. The
   * transfer's own connection is no use for this: Chrome can skip public addresses entirely once
   * a local-network path is known. STUN only, so no relay is touched.
   */
  private async probeNat(ice: IceServer[]): Promise<void> {
    const stun = ice.flatMap((s) => s.urls).filter((u) => u.startsWith("stun:"));
    this.udpServers = udpServerCount(stun);
    if (stun.length === 0) return;
    let probe: RTCPeerConnection | undefined;
    try {
      probe = new RTCPeerConnection({ iceServers: [{ urls: stun }] });
      probe.createDataChannel("probe");
      const done = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, NAT_PROBE_MS);
        (probe as RTCPeerConnection).addEventListener("icecandidate", (e) => {
          const c = e.candidate;
          if (!c) {
            clearTimeout(timer);
            resolve();
            return;
          }
          if (addressFamily(c.address) === "IPv6" && c.type !== "host") this.ipv6 = true;
          if (c.type !== "srflx" || !c.address || c.port === null) return;
          this.publicCandidates++;
          const ports = this.publicPorts.get(c.address) ?? [];
          ports.push(c.port);
          this.publicPorts.set(c.address, ports);
        });
      });
      await probe.setLocalDescription(await probe.createOffer());
      await done;
    } catch {
      // Diagnostics only: a failed probe just leaves the NAT as unknown.
    } finally {
      probe?.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const lane of this.lanes.values()) lane.close();
    this.lanes.clear();
    this.ctrl.close();
    this.data.close();
    this.pc.close();
  }

  private async connect(): Promise<PeerReady> {
    if (this.role === "sender") {
      await this.pc.setLocalDescription(await this.pc.createOffer());
      const local = this.pc.localDescription as RTCSessionDescription;
      await this.send({ t: "sdp", type: "offer", sdp: local.sdp });
    }
    await withTimeout(
      Promise.all([opened(this.ctrl), opened(this.data)]),
      this.options.timeoutMs ?? CONNECT_TIMEOUT_MS,
      () => new TwocanError("E_ICE_FAILED", "no connection between the browsers"),
      this.failedPromise(),
    );
    this.connectMs = Math.round(performance.now() - this.startedAt);
    this.connection = await connectionType(this.pc);
    return { transport: this.bundle, connection: this.connection };
  }

  private failedPromise(): Promise<never> {
    return new Promise((_, reject) => {
      this.pc.addEventListener("connectionstatechange", () => {
        if (this.pc.connectionState === "failed") reject(new TwocanError("E_ICE_FAILED"));
      });
    });
  }

  private async send(message: PeerSignal): Promise<void> {
    if (!this.closed) await this.signal(message);
  }

  private watchSilence(): void {
    const { silentMs, onSilent } = this.options;
    if (silentMs === undefined || !onSilent) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.pc.addEventListener("connectionstatechange", () => {
      clearTimeout(timer);
      if (this.pc.connectionState !== "disconnected") return;
      timer = setTimeout(() => {
        if (!this.closed && this.pc.connectionState === "disconnected") onSilent();
      }, silentMs);
    });
  }

  /** A message from the other side's `Peer` of the same attempt. */
  async onSignal(m: PeerSignal): Promise<void> {
    if (this.closed || m.t === "resume" || m.t === "more" || m.t === "lost") return;
    if (m.t === "lane") {
      await this.onLane(m).catch(() => this.dropLane(m.lane));
      return;
    }
    if (m.t === "sdp") {
      // Only the sender offers and only the receiver answers.
      if ((m.type === "offer") !== (this.role === "receiver")) return;
      await this.pc.setRemoteDescription({ type: m.type, sdp: m.sdp });
      this.remoteSet = true;
      for (const c of this.pendingCandidates.splice(0))
        await this.pc.addIceCandidate(c).catch(() => {});
      if (m.type === "offer") {
        await this.pc.setLocalDescription(await this.pc.createAnswer());
        const local = this.pc.localDescription as RTCSessionDescription;
        await this.send({ t: "sdp", type: "answer", sdp: local.sdp });
      }
      return;
    }
    if (!m.candidate) return;
    if (this.remoteSet) await this.pc.addIceCandidate(m.candidate).catch(() => {});
    else if (this.pendingCandidates.length < 64) this.pendingCandidates.push(m.candidate);
  }

  private async onLane(m: Extract<PeerSignal, { t: "lane" }>): Promise<void> {
    const known = this.lanes.get(m.lane);
    if (this.role === "sender") {
      if (m.type === "answer" && known) await known.accept(m.sdp);
      return;
    }
    if (m.type !== "offer" || known) return;
    // The sender can get here first; whether TURN may be used depends on our own path.
    await this.ready;
    const conn = new LaneConnection(this.laneIce());
    this.lanes.set(m.lane, conn);
    this.joinWhenOpen(m.lane, conn);
    await this.send({ t: "lane", lane: m.lane, type: "answer", sdp: await conn.answer(m.sdp) });
  }

  private primary(): PeerTransport {
    const { ctrl, data, pc } = this;
    let handlers: TransportHandlers | undefined;
    const early: { ch: "ctrl" | "data"; bytes: Uint8Array }[] = [];
    let closedOnce = false;
    const onClose = () => {
      if (closedOnce) return;
      closedOnce = true;
      handlers?.onClose();
    };
    ctrl.onmessage = (e) => {
      const bytes = new Uint8Array(e.data as ArrayBuffer);
      if (handlers) handlers.onControl(bytes);
      else early.push({ ch: "ctrl", bytes });
    };
    data.onmessage = (e) => {
      const bytes = new Uint8Array(e.data as ArrayBuffer);
      if (handlers) handlers.onData(bytes);
      else early.push({ ch: "data", bytes });
    };
    data.onbufferedamountlow = () => handlers?.onDataDrain();
    ctrl.onclose = onClose;
    data.onclose = onClose;
    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") onClose();
    });
    return {
      sendControl: (m) => ctrl.readyState === "open" && ctrl.send(m as Uint8Array<ArrayBuffer>),
      sendData: (f) => data.readyState === "open" && data.send(f as Uint8Array<ArrayBuffer>),
      get dataBufferedAmount() {
        return data.bufferedAmount;
      },
      setDataLowWater: (bytes) => {
        data.bufferedAmountLowThreshold = bytes;
      },
      connect: (h) => {
        handlers = h;
        for (const m of early.splice(0)) (m.ch === "ctrl" ? h.onControl : h.onData)(m.bytes);
      },
      close: () => this.close(),
    };
  }
}

function opened(ch: RTCDataChannel): Promise<void> {
  if (ch.readyState === "open") return Promise.resolve();
  return new Promise((resolve, reject) => {
    ch.addEventListener("open", () => resolve(), { once: true });
    ch.addEventListener("close", () => reject(new TwocanError("E_ICE_FAILED")), { once: true });
  });
}

function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  error: () => Error,
  ...races: Promise<never>[]
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(error()), ms);
  });
  return Promise.race([p, timeout, ...races]).finally(() => clearTimeout(timer));
}

/** Direct or relayed, from the selected candidate pair. */
export async function connectionType(pc: RTCPeerConnection): Promise<ConnectionType> {
  return connectionOf(readPath(await pc.getStats()));
}
