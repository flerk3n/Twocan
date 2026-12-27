import { describe, expect, it } from "vitest";
import { DIRECT_LANES, MAX_LANES, planLanes, RELAY_LANES } from "./lane-plan.ts";
import type { CandidateKind, PathStats } from "./path-stats.ts";

const path = (local: CandidateKind, remote: CandidateKind, rttMs: number | null): PathStats => ({
  rttMs,
  local: { kind: local, family: "IPv4", protocol: "udp" },
  remote: { kind: remote, family: "IPv4", protocol: "udp" },
  wireSent: null,
  wireReceived: null,
  checksSent: null,
  checksAnswered: null,
});
const BIG = 100_000_000;

describe("planLanes", () => {
  it("uses several connections when either side is on a relay", () => {
    expect(planLanes(path("relay", "srflx", 40), BIG)).toBe(RELAY_LANES);
    expect(planLanes(path("host", "relay", 5), BIG)).toBe(RELAY_LANES);
  });
  it("uses some across the internet and one on the same network", () => {
    expect(planLanes(path("srflx", "prflx", 60), BIG)).toBe(DIRECT_LANES);
    expect(planLanes(path("host", "host", 60), BIG)).toBe(1);
    expect(planLanes(path("host", "prflx", 2), BIG)).toBe(1);
  });
  it("keeps one for small transfers and unknown paths", () => {
    expect(planLanes(path("relay", "relay", 40), 100_000)).toBe(1);
    expect(planLanes(path("srflx", "srflx", null), BIG)).toBe(1);
    expect(planLanes(null, BIG)).toBe(1);
  });
  it("clamps an override", () => {
    expect(planLanes(null, 0, 3)).toBe(3);
    expect(planLanes(null, 0, 500)).toBe(MAX_LANES);
  });
});
