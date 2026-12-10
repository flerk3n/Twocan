import type { ConnectionType } from "@twocan/protocol";

/**
 * Reads the network path out of `RTCPeerConnection.getStats()` for the diagnostics readout.
 * Pure functions over plain stats objects, so they can be tested without a browser. Addresses
 * are reduced to their family here; no IP address leaves this file.
 */

type Stat = Record<string, unknown> & { id?: string; type?: string };
/** `RTCStatsReport` or anything shaped like it. */
export type StatsLike = ReadonlyMap<string, unknown>;

export type CandidateKind = "host" | "srflx" | "prflx" | "relay" | "unknown";
export type AddressFamily = "IPv4" | "IPv6" | "hidden" | "unknown";

export type PathEnd = {
  kind: CandidateKind;
  family: AddressFamily;
  /** Transport between this browser and its first hop: udp or tcp. */
  protocol: string;
  /** For relay candidates: how this browser reaches the relay (udp, tcp, tls). */
  relayProtocol?: string;
};

export type PathStats = {
  /** Latest round-trip time on the chosen path, from connectivity checks. */
  rttMs: number | null;
  local: PathEnd | null;
  remote: PathEnd | null;
  /** Bytes on the wire for the chosen path, including headers and resent packets. */
  wireSent: number | null;
  wireReceived: number | null;
  /** Connectivity checks sent and answered. Unanswered checks hint at packet loss. */
  checksSent: number | null;
  checksAnswered: number | null;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function all(stats: StatsLike): Stat[] {
  return [...stats.values()] as Stat[];
}

/** The candidate pair the browser is using, or undefined before it picks one. */
export function selectedPair(stats: StatsLike): Stat | undefined {
  const list = all(stats);
  for (const s of list) {
    if (s.type === "transport" && typeof s.selectedCandidatePairId === "string") {
      const pair = stats.get(s.selectedCandidatePairId) as Stat | undefined;
      if (pair) return pair;
    }
  }
  // Firefox and Safari have no transport stats; they flag the chosen pair on the pair itself.
  return (
    list.find((s) => s.type === "candidate-pair" && s.selected === true) ??
    list.find((s) => s.type === "candidate-pair" && s.nominated === true && s.state === "succeeded")
  );
}

export function addressFamily(address: unknown): AddressFamily {
  if (typeof address !== "string" || address === "") return "unknown";
  if (address.endsWith(".local")) return "hidden";
  return address.includes(":") ? "IPv6" : "IPv4";
}

function candidateKind(v: unknown): CandidateKind {
  return v === "host" || v === "srflx" || v === "prflx" || v === "relay" ? v : "unknown";
}

function end(stats: StatsLike, id: unknown): PathEnd | null {
  if (typeof id !== "string") return null;
  const c = stats.get(id) as Stat | undefined;
  if (!c) return null;
  const relayProtocol = typeof c.relayProtocol === "string" ? c.relayProtocol : undefined;
  return {
    kind: candidateKind(c.candidateType),
    family: addressFamily(c.address ?? c.ip),
    protocol: typeof c.protocol === "string" ? c.protocol : "unknown",
    ...(relayProtocol ? { relayProtocol } : {}),
  };
}

export function readPath(stats: StatsLike): PathStats {
  const pair = selectedPair(stats);
  if (!pair) {
    return {
      rttMs: null,
      local: null,
      remote: null,
      wireSent: null,
      wireReceived: null,
      checksSent: null,
      checksAnswered: null,
    };
  }
  const rtt = num(pair.currentRoundTripTime);
  return {
    rttMs: rtt === null ? null : Math.round(rtt * 1000),
    local: end(stats, pair.localCandidateId),
    remote: end(stats, pair.remoteCandidateId),
    wireSent: num(pair.bytesSent),
    wireReceived: num(pair.bytesReceived),
    checksSent: num(pair.requestsSent),
    checksAnswered: num(pair.responsesReceived),
  };
}

/** Direct or relayed, from the chosen pair. */
export function connectionOf(path: PathStats): ConnectionType {
  const { local, remote } = path;
  if (!local || !remote) return "none";
  if (local.kind !== "relay" && remote.kind !== "relay") return "direct";
  const proto = local.kind === "relay" ? local.relayProtocol : remote.relayProtocol;
  return proto === "tls" ? "relay-tls" : proto === "tcp" ? "relay-tcp" : "relay-udp";
}

/**
 * How this network's NAT maps ports, judged from the public ("server reflexive") candidates the
 * browser gathered. Each STUN or TURN server reports the public address and port it saw.
 *
 * - `changes-port`: one public address showed different ports to different servers (hard,
 *   "symmetric" NAT). Direct connections fail when the other side is hard too.
 * - `same-port`: one port for every server. Browsers drop duplicate candidates, so this is
 *   inferred from seeing one port while asking at least two servers.
 * - `unknown`: too little to go on (one server, relay-only, or no public candidates).
 */
export type NatMapping = "same-port" | "changes-port" | "unknown";

export function natMapping(
  portsByAddress: ReadonlyMap<string, readonly number[]>,
  udpServers: number,
): NatMapping {
  let any = false;
  for (const ports of portsByAddress.values()) {
    if (new Set(ports).size > 1) return "changes-port";
    if (ports.length > 0) any = true;
  }
  return any && udpServers >= 2 ? "same-port" : "unknown";
}

/** STUN and TURN-over-UDP servers in an ICE config: the ones that report a public UDP port. */
export function udpServerCount(urls: readonly string[]): number {
  return urls.filter((u) => u.startsWith("stun:") || (/^turn:/.test(u) && !/transport=tcp/.test(u)))
    .length;
}
