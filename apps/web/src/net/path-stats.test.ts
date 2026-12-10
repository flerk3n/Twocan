import { describe, expect, it } from "vitest";
import {
  addressFamily,
  connectionOf,
  natMapping,
  readPath,
  type StatsLike,
  udpServerCount,
} from "./path-stats.ts";

const report = (entries: Record<string, unknown>[]): StatsLike =>
  new Map(entries.map((e) => [e.id as string, e]));

const chromeLike = report([
  { id: "T", type: "transport", selectedCandidatePairId: "P" },
  {
    id: "P",
    type: "candidate-pair",
    localCandidateId: "L",
    remoteCandidateId: "R",
    currentRoundTripTime: 0.0234,
    bytesSent: 1000,
    bytesReceived: 50,
    requestsSent: 10,
    responsesReceived: 9,
  },
  {
    id: "L",
    type: "local-candidate",
    candidateType: "srflx",
    address: "203.0.113.9",
    protocol: "udp",
  },
  {
    id: "R",
    type: "remote-candidate",
    candidateType: "prflx",
    address: "2001:db8::1",
    protocol: "udp",
  },
]);

describe("path stats", () => {
  it("reads the chosen pair, reducing addresses to their family", () => {
    const p = readPath(chromeLike);
    expect(p).toEqual({
      rttMs: 23,
      local: { kind: "srflx", family: "IPv4", protocol: "udp" },
      remote: { kind: "prflx", family: "IPv6", protocol: "udp" },
      wireSent: 1000,
      wireReceived: 50,
      checksSent: 10,
      checksAnswered: 9,
    });
    expect(JSON.stringify(p)).not.toMatch(/203\.0|2001:db8/);
    expect(connectionOf(p)).toBe("direct");
  });

  it("finds the pair the Firefox and Safari way, and names the relay route", () => {
    const p = readPath(
      report([
        { id: "P0", type: "candidate-pair", state: "failed" },
        {
          id: "P",
          type: "candidate-pair",
          selected: true,
          localCandidateId: "L",
          remoteCandidateId: "R",
        },
        {
          id: "L",
          type: "local-candidate",
          candidateType: "relay",
          relayProtocol: "tls",
          address: "x.local",
        },
        { id: "R", type: "remote-candidate", candidateType: "host", address: "abc.local" },
      ]),
    );
    expect(p.local).toEqual({
      kind: "relay",
      family: "hidden",
      protocol: "unknown",
      relayProtocol: "tls",
    });
    expect(p.rttMs).toBeNull();
    expect(connectionOf(p)).toBe("relay-tls");
  });

  it("is empty before a pair is chosen", () => {
    const p = readPath(report([{ id: "P", type: "candidate-pair", state: "in-progress" }]));
    expect(p.local).toBeNull();
    expect(connectionOf(p)).toBe("none");
  });

  it("classifies address families", () => {
    expect(addressFamily("192.0.2.1")).toBe("IPv4");
    expect(addressFamily("fe80::1")).toBe("IPv6");
    expect(addressFamily("0b5e.local")).toBe("hidden");
    expect(addressFamily(undefined)).toBe("unknown");
  });
});

describe("NAT mapping", () => {
  it("is hard when one address shows different ports to different servers", () => {
    expect(natMapping(new Map([["a", [50052, 50051]]]), 2)).toBe("changes-port");
  });
  it("is easy when one port was seen while asking two or more servers", () => {
    expect(natMapping(new Map([["a", [41000]]]), 3)).toBe("same-port");
  });
  it("is unknown with one server or no public candidates", () => {
    expect(natMapping(new Map([["a", [41000]]]), 1)).toBe("unknown");
    expect(natMapping(new Map(), 4)).toBe("unknown");
  });
  it("counts the servers that report a UDP port", () => {
    expect(
      udpServerCount([
        "stun:stun.cloudflare.com:3478",
        "stun:stun.cloudflare.com:443",
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:3478?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
      ]),
    ).toBe(3);
  });
});
