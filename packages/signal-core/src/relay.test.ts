import type { Report } from "@twocan/protocol";
import { describe, expect, it } from "vitest";
import { coturnIceProvider, stunOnlyProvider } from "./ice.ts";
import { browserKey, grantIce, MemoryRelayLedger, relayStatus } from "./relay.ts";
import { type FakeClient, testHub, token } from "./test-support.ts";

const GB = 1_000_000_000;
const policy = { poolBytes: 900 * GB, allowanceBytes: 5 * GB, transferBytes: 5 * GB };
const turn = coturnIceProvider({
  secret: "0123456789abcdef",
  stunUrls: ["stun:turn.test:3478"],
  turnUrls: ["turn:turn.test:3478"],
  now: () => 0,
  label: () => "x",
});
const request = { roomId: "r", role: "sender" as const, browserToken: "tok" };
const fallback = [{ urls: ["stun:stun.test:3478"] }];

const report = (relayedUnits: number, role: "sender" | "receiver" = "sender"): Report => ({
  outcome: "completed",
  role,
  connection: relayedUnits > 0 ? "relay-udp" : "direct",
  tier: "full",
  sizeBand: 1,
  speedBand: 1,
  durationBand: 1,
  filesBand: 0,
  relayedBand: 0,
  relayedUnits,
});

describe("relay status", () => {
  it("reports the pool percentage and the browser's remaining allowance", () => {
    expect(relayStatus(policy, 450 * GB, 2 * GB, true)).toEqual({
      available: true,
      reason: null,
      poolUsedPct: 50,
      allowanceLeft: 3 * GB,
      transferLimit: 3 * GB,
    });
  });

  it("closes the relay when the pool or the allowance is used up", () => {
    expect(relayStatus(policy, 900 * GB, 0, true)).toMatchObject({
      available: false,
      reason: "pool",
      poolUsedPct: 100,
    });
    expect(relayStatus(policy, 0, 5 * GB, true)).toMatchObject({
      available: false,
      reason: "allowance",
    });
    expect(relayStatus(policy, 0, 0, false)).toMatchObject({
      available: false,
      reason: "not-configured",
    });
  });
});

describe("ledger", () => {
  it("charges allowances per browser and resets every month", async () => {
    let t = Date.UTC(2026, 11, 31, 23, 0);
    const ledger = new MemoryRelayLedger(policy, () => t);
    await ledger.record("a", 4 * GB, 4 * GB);
    expect((await ledger.status("a", true)).allowanceLeft).toBe(1 * GB);
    expect((await ledger.status("b", true)).allowanceLeft).toBe(5 * GB);
    t = Date.UTC(2027, 0, 1, 0, 1);
    expect(await ledger.status("a", true)).toMatchObject({ allowanceLeft: 5 * GB, poolUsedPct: 0 });
  });

  it("only raises the pool when reconciling with outside measurements", async () => {
    const ledger = new MemoryRelayLedger(policy);
    await ledger.record("a", 1 * GB, 90 * GB);
    await ledger.reconcilePool(45 * GB);
    expect((await ledger.status("a", true)).poolUsedPct).toBe(10);
    await ledger.reconcilePool(450 * GB);
    expect((await ledger.status("a", true)).poolUsedPct).toBe(50);
  });

  it("never stores browser tokens in the clear", () => {
    expect(browserKey("secret-token")).not.toContain("secret");
    expect(browserKey("a")).toBe(browserKey("a"));
  });
});

describe("granting ICE", () => {
  it("includes TURN while the relay is available", async () => {
    const grant = await grantIce(turn, new MemoryRelayLedger(policy), request, fallback);
    expect(grant.relay.available).toBe(true);
    expect(grant.ice.some((s) => JSON.stringify(s.urls).includes("turn:"))).toBe(true);
  });

  it("mints no TURN credential once the allowance is spent", async () => {
    const ledger = new MemoryRelayLedger(policy);
    await ledger.record("tok", 5 * GB, 5 * GB);
    let minted = 0;
    const grant = await grantIce(
      {
        issue: async (r) => {
          minted++;
          return turn.issue(r);
        },
      },
      ledger,
      request,
      fallback,
    );
    expect(minted).toBe(0);
    expect(grant).toEqual({
      ice: fallback,
      relay: expect.objectContaining({ available: false, reason: "allowance" }),
    });
  });

  it("says when no relay is configured at all", async () => {
    const grant = await grantIce(
      stunOnlyProvider(),
      new MemoryRelayLedger(policy),
      request,
      fallback,
    );
    expect(grant.relay).toMatchObject({ available: false, reason: "not-configured" });
  });
});

describe("relay accounting through rooms", () => {
  async function pairedRoom(ledger: MemoryRelayLedger) {
    const env = testHub({ ice: turn, relay: ledger });
    const sender = env.connect();
    await sender.send({ t: "create", browserToken: token(1) });
    const created = sender.last();
    if (created?.t !== "created") throw new Error("expected created");
    const receiver = env.connect(`?room=${created.roomId}`, "198.51.100.1");
    await receiver.send({ t: "join", roomId: created.roomId, browserToken: token(2) });
    return { env, sender, receiver, created };
  }

  const reportFrom = (c: FakeClient, units: number, role: "sender" | "receiver") =>
    c.send({ t: "report", report: report(units, role) });

  it("tells clients the relay status when the room is created and joined", async () => {
    const { created, receiver } = await pairedRoom(new MemoryRelayLedger(policy));
    expect(created.relay).toMatchObject({ available: true, transferLimit: 5 * GB });
    expect(receiver.last()).toMatchObject({ t: "joined", relay: { available: true } });
  });

  it("charges both browsers but the pool only once per transfer", async () => {
    const ledger = new MemoryRelayLedger(policy);
    const { sender, receiver } = await pairedRoom(ledger);
    await reportFrom(sender, 300, "sender"); // 3 GB
    await reportFrom(receiver, 290, "receiver"); // slightly lower count from the other side
    expect((await ledger.status(token(1), true)).allowanceLeft).toBe(2 * GB);
    expect((await ledger.status(token(2), true)).allowanceLeft).toBe(5 * GB - 2.9 * GB);
    expect((await ledger.status(token(3), true)).poolUsedPct).toBeCloseTo((3 / 900) * 100, 1);
  });

  it("ignores repeated or lower reports", async () => {
    const ledger = new MemoryRelayLedger(policy);
    const { sender } = await pairedRoom(ledger);
    await reportFrom(sender, 100, "sender");
    await reportFrom(sender, 100, "sender");
    await reportFrom(sender, 50, "sender");
    expect((await ledger.status(token(1), true)).allowanceLeft).toBe(4 * GB);
  });

  it("hands out STUN only after the browser's allowance is spent", async () => {
    const ledger = new MemoryRelayLedger(policy);
    const { sender } = await pairedRoom(ledger);
    await reportFrom(sender, 500, "sender");
    await sender.send({ t: "refresh-ice" });
    expect(sender.last()).toMatchObject({
      t: "ice",
      ice: [{ urls: ["stun:stun.cloudflare.com:3478"] }],
      relay: { available: false, reason: "allowance" },
    });
  });
});
