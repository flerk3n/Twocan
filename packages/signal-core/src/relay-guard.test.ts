import { describe, expect, it } from "vitest";
import { coturnIceProvider } from "./ice.ts";
import { grantIce, guardedStatus, MemoryRelayLedger, type RelayLedger } from "./relay.ts";
import {
  BLIND_LIMIT_MS,
  cloudflareRelayMeter,
  type GuardState,
  type GuardStore,
  type LiveCredential,
  MEASURE_EVERY_MS,
  RelayGuard,
  type RelayUsage,
} from "./relay-guard.ts";

const GB = 1_000_000_000;
const HOUR = 60 * 60_000;
const limits = { poolBytes: 900 * GB, roomBytes: 7 * GB };

function memoryStore(): GuardStore & { live: Map<string, LiveCredential> } {
  let state: GuardState | undefined;
  const live = new Map<string, LiveCredential>();
  const blocked = new Map<string, number>();
  return {
    live,
    load: async () => state,
    save: async (s) => {
      state = s;
    },
    credentials: async () => [...live.values()],
    addCredential: async (c) => void live.set(c.username, c),
    removeCredentials: async (names) => {
      for (const n of names) live.delete(n);
    },
    blocked: async () => blocked,
    block: async (tag, until) => void blocked.set(tag, until),
    unblock: async (tags) => {
      for (const t of tags) blocked.delete(t);
    },
  };
}

function setup() {
  const world = {
    now: Date.UTC(2026, 11, 28),
    usage: { totalBytes: 0, peakMinuteBytes: 0, byTag: new Map() } as RelayUsage,
    /** Set to make measuring fail. */
    down: false,
    refuseRevoke: false,
    revoked: [] as string[],
    measured: 0,
  };
  const store = memoryStore();
  const guard = new RelayGuard(
    store,
    {
      measure: async () => {
        world.measured++;
        if (world.down) throw new Error("down");
        return world.usage;
      },
      revoke: async (username) => {
        if (world.refuseRevoke) throw new Error("refused");
        world.revoked.push(username);
      },
    },
    limits,
    () => world.now,
  );
  const watch = (username: string, tag = "room:a") =>
    guard.watch({ username, tag, expiresAt: world.now + HOUR });
  const use = (total: number, rooms: Record<string, number> = {}, peakMinuteBytes = 0) => {
    world.usage = { totalBytes: total, peakMinuteBytes, byTag: new Map(Object.entries(rooms)) };
  };
  return { world, store, guard, watch, use };
}

describe("relay guard", () => {
  it("measures before the first credential, then leaves it to the timer", async () => {
    const { world, guard, watch } = setup();
    expect(await watch("u1")).toBe(true);
    expect(await watch("u2")).toBe(true);
    expect(world.measured).toBe(1);
    expect(await guard.run()).toBe(world.now + MEASURE_EVERY_MS);
  });

  it("revokes everything at the pool limit, whatever clients reported", async () => {
    const { world, store, guard, watch, use } = setup();
    await watch("u1", "room:a");
    await watch("u2", "room:b");
    use(900 * GB);
    await guard.run();
    expect(world.revoked).toEqual(["u1", "u2"]);
    expect(store.live.size).toBe(0);
    expect((await guard.check("room:c")).verdict).toBe("pool");
    expect(await watch("u3", "room:c")).toBe(false);
  });

  it("closes early when usage climbs too fast to stop at the limit", async () => {
    const { world, guard, watch, use } = setup();
    await watch("u1");
    // A few ordinary transfers at once are nowhere near a problem.
    use(500 * GB, {}, 6 * GB);
    await guard.run();
    expect(world.revoked).toEqual([]);
    // A flood is: by the time it could be stopped, the free tier would be gone.
    use(190 * GB, {}, 75 * GB);
    await guard.run();
    expect(world.revoked).toEqual(["u1"]);
    expect((await guard.check("room:a")).verdict).toBe("pool");
  });

  it("opens again once old usage has left the window", async () => {
    const { world, guard, use } = setup();
    use(900 * GB);
    expect((await guard.check("room:a")).verdict).toBe("pool");
    const next = await guard.run();
    expect(next).not.toBeNull();
    world.now = next as number;
    use(800 * GB);
    await guard.run();
    expect((await guard.check("room:a")).verdict).toBe("open");
  });

  it("revokes only the room that went over, and gives it no new credential", async () => {
    const { world, guard, watch, use } = setup();
    await watch("sender", "room:big");
    await watch("receiver", "room:big");
    await watch("other", "room:ok");
    use(12 * GB, { "room:big": 7 * GB, "room:ok": 5.7 * GB });
    await guard.run();
    expect(world.revoked.sort()).toEqual(["receiver", "sender"]);
    expect((await guard.check("room:big")).verdict).toBe("blocked");
    expect((await guard.check("room:ok")).verdict).toBe("open");
    // One that was being issued during the check is caught on the next run.
    expect(await watch("late", "room:big")).toBe(false);
    await guard.run();
    expect(world.revoked).toContain("late");
  });

  it("stays closed if usage was never measured", async () => {
    const { world, guard, watch } = setup();
    world.down = true;
    expect((await guard.check("room:a")).verdict).toBe("unmeasured");
    expect(await watch("u1")).toBe(false);
    world.down = false;
    await guard.run();
    expect((await guard.check("room:a")).verdict).toBe("open");
  });

  it("rides out a short outage and closes the relay in a long one", async () => {
    const { world, guard, watch } = setup();
    await watch("u1");
    world.down = true;
    await guard.run();
    world.now += BLIND_LIMIT_MS - 1;
    expect((await guard.check("room:a")).verdict).toBe("open");
    world.now += 1;
    await guard.run();
    expect(world.revoked).toEqual(["u1"]);
    expect((await guard.check("room:a")).verdict).toBe("unmeasured");
    // Still retries with nothing live, so it recovers by itself.
    world.now += HOUR;
    expect(await guard.run()).toBeGreaterThan(world.now);
    world.down = false;
    await guard.run();
    expect((await guard.check("room:a")).verdict).toBe("open");
  });

  it("tries again when a revocation fails", async () => {
    const { world, store, guard, watch, use } = setup();
    await watch("u1");
    use(900 * GB);
    world.refuseRevoke = true;
    expect(await guard.run()).toBe(world.now + MEASURE_EVERY_MS);
    expect(store.live.has("u1")).toBe(true);
    world.refuseRevoke = false;
    await guard.run();
    expect(world.revoked).toEqual(["u1"]);
  });

  it("revokes in batches that fit one Worker run", async () => {
    const { world, guard, watch, use } = setup();
    for (let i = 0; i < 95; i++) await watch(`u${i}`);
    use(900 * GB);
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      const next = (await guard.run()) as number;
      waits.push(next - world.now);
      world.now = next;
    }
    expect(waits.slice(0, 2)).toEqual([1_000, 1_000]);
    expect(new Set(world.revoked).size).toBe(95);
  });

  it("goes quiet after the last credential has expired and its usage has settled", async () => {
    const { world, store, guard, watch } = setup();
    await watch("u1");
    let next = await guard.run();
    let runs = 0;
    while (next !== null && runs++ < 1_000) {
      world.now = next;
      next = await guard.run();
    }
    expect(next).toBeNull();
    expect(store.live.size).toBe(0);
    expect(world.now).toBeGreaterThan(Date.UTC(2026, 11, 28) + HOUR);
    expect(world.revoked).toEqual([]);
  });
});

describe("what clients are told", () => {
  const policy = { ...limits, allowanceBytes: 5 * GB, transferBytes: 5 * GB };
  it("uses measured usage for the meter and explains a closed relay", () => {
    const at = (verdict: "open" | "pool" | "blocked" | "unmeasured", usedBytes: number) =>
      guardedStatus(policy, { verdict, usedBytes }, 1 * GB, true);
    expect(at("open", 450 * GB)).toMatchObject({
      available: true,
      poolUsedPct: 50,
      allowanceLeft: 4 * GB,
    });
    expect(at("pool", 900 * GB)).toMatchObject({ available: false, reason: "pool" });
    expect(at("pool", 200 * GB)).toMatchObject({ available: false, reason: "pool" });
    expect(at("blocked", 0)).toMatchObject({ available: false, reason: "allowance" });
    expect(at("unmeasured", 0)).toMatchObject({ available: false, reason: "not-configured" });
  });
});

describe("issuing with a guard", () => {
  const request = { roomId: "r", role: "sender" as const, browserToken: "tok" };
  const fallback = [{ urls: ["stun:stun.test:3478"] }];
  const turn = coturnIceProvider({
    secret: "0123456789abcdef",
    stunUrls: ["stun:turn.test:3478"],
    turnUrls: ["turn:turn.test:3478"],
    now: () => 0,
    label: () => "x",
  });
  const ledger = (watch: RelayLedger["watch"]): RelayLedger => {
    const memory = new MemoryRelayLedger();
    return {
      status: (token, configured) => memory.status(token, configured),
      record: (token, allowance, pool) => memory.record(token, allowance, pool),
      watch,
    };
  };

  it("registers the credential before handing it out", async () => {
    const seen: LiveCredential[] = [];
    const grant = await grantIce(
      turn,
      ledger(async (c) => seen.push(c) > 0),
      request,
      fallback,
      () => 1_000,
    );
    expect(seen).toEqual([{ username: "3600:x", tag: "room:r", expiresAt: 3_601_000 }]);
    expect(JSON.stringify(grant.ice)).toContain("turn:");
  });

  it("keeps it back if the relay closed meanwhile", async () => {
    const grant = await grantIce(
      turn,
      ledger(async () => false),
      request,
      fallback,
    );
    expect(grant.ice).toEqual(fallback);
  });
});

describe("cloudflare relay meter", () => {
  const meter = (respond: () => Response, calls: Request[] = []) =>
    cloudflareRelayMeter({
      accountId: "acct",
      analyticsToken: "read-only",
      keyId: "key",
      keyToken: "secret",
      fetch: async (input, init) => {
        calls.push(new Request(input as string, init));
        return respond();
      },
    });
  const answer =
    (accounts: unknown, errors: unknown = null) =>
    () =>
      Response.json({ data: { viewer: { accounts } }, errors });

  it("reads the total and the usage per room", async () => {
    const calls: Request[] = [];
    const usage = await meter(
      answer([
        {
          total: [{ sum: { egressBytes: 12 } }],
          busiest: [{ dimensions: {}, sum: { egressBytes: 3 } }],
          rooms: [
            { dimensions: { customIdentifier: "room:a" }, sum: { egressBytes: 7 } },
            { dimensions: { customIdentifier: "" }, sum: { egressBytes: 5 } },
          ],
        },
      ]),
      calls,
    ).measure(Date.UTC(2026, 11, 28));
    expect(usage).toEqual({ totalBytes: 12, peakMinuteBytes: 3, byTag: new Map([["room:a", 7]]) });
    expect(calls[0]?.headers.get("Authorization")).toBe("Bearer read-only");
    expect(await calls[0]?.json()).toMatchObject({
      variables: { account: "acct", month: "2026-11-27T00:00:00.000Z" },
    });
  });

  it("accepts no rows as no usage", async () => {
    const usage = await meter(answer([{ total: [], busiest: [], rooms: [] }])).measure(0);
    expect(usage.totalBytes).toBe(0);
  });

  it.each([
    ["an error", answer(null, [{ message: "not authorized" }])],
    ["no account", answer([])],
    ["a missing list", answer([{ total: [], rooms: [] }])],
    [
      "a wrong number",
      answer([{ total: [{ sum: { egressBytes: null } }], busiest: [], rooms: [] }]),
    ],
    ["a failed request", () => new Response("no", { status: 403 })],
  ])("never reads %s as no usage", async (_name, respond) => {
    await expect(meter(respond).measure(0)).rejects.toThrow();
  });

  it("revokes by username, and accepts one that is already gone", async () => {
    const calls: Request[] = [];
    await meter(() => new Response(null, { status: 204 }), calls).revoke("a/b");
    expect(calls[0]?.url).toBe(
      "https://rtc.live.cloudflare.com/v1/turn/keys/key/credentials/a%2Fb/revoke",
    );
    expect(calls[0]?.headers.get("Authorization")).toBe("Bearer secret");
    await meter(() => new Response("{}", { status: 404 })).revoke("gone");
    await expect(meter(() => new Response("{}", { status: 500 })).revoke("x")).rejects.toThrow();
  });
});
