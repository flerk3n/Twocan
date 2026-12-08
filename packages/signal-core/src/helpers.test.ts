import { createHmac } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cloudflareIceProvider, coturnIceProvider } from "./ice.ts";
import { NameplateAllocator } from "./nameplates.ts";
import { NetworkKeyer, networkOf } from "./network-key.ts";
import { perWindow, RateLimiter } from "./rate-limit.ts";

const request = { roomId: "room", role: "sender" as const, browserToken: "b" };

describe("nameplates", () => {
  it("always hands out the smallest free number", () => {
    const a = new NameplateAllocator();
    expect([a.allocate("a"), a.allocate("b"), a.allocate("c")]).toEqual([1, 2, 3]);
    a.release(2, "b");
    expect(a.allocate("d")).toBe(2);
    a.release(3, "c");
    a.release(2, "d");
    expect(a.allocate("e")).toBe(2);
  });

  it("ignores releases by the wrong room and runs out cleanly", () => {
    const a = new NameplateAllocator(2);
    a.allocate("a");
    a.allocate("b");
    a.release(1, "someone-else");
    expect(a.lookup(1)).toBe("a");
    expect(a.allocate("c")).toBeNull();
  });

  it("matches a simple model under random use", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.boolean(), fc.nat(20)), { maxLength: 200 }), (ops) => {
        const a = new NameplateAllocator(50);
        const used = new Map<number, string>();
        let id = 0;
        for (const [alloc, pick] of ops) {
          if (alloc || used.size === 0) {
            const room = `r${id++}`;
            const n = a.allocate(room);
            let expected = 1;
            while (used.has(expected)) expected++;
            expect(n).toBe(expected > 50 ? null : expected);
            if (n !== null) used.set(n, room);
          } else {
            const [n, room] = [...used][pick % used.size] as [number, string];
            a.release(n, room);
            used.delete(n);
          }
        }
        const restored = NameplateAllocator.fromJSON(a.toJSON(), 50);
        let expected = 1;
        while (used.has(expected)) expected++;
        expect(restored.allocate("x")).toBe(expected > 50 ? null : expected);
      }),
    );
  });
});

describe("rate limiter", () => {
  it("allows a burst, then refills over time", () => {
    let t = 0;
    const r = new RateLimiter(perWindow(3, 3000), () => t);
    expect([r.take("k"), r.take("k"), r.take("k"), r.take("k")]).toEqual([true, true, true, false]);
    t += 1000;
    expect(r.take("k")).toBe(true);
    expect(r.take("k")).toBe(false);
    expect(r.take("other")).toBe(true);
  });

  it("stays bounded in memory", () => {
    let t = 0;
    const r = new RateLimiter(perWindow(1, 1000), () => t, 100);
    for (let i = 0; i < 1000; i++) r.take(`k${i}`);
    expect(r.size).toBeLessThanOrEqual(100);
    t += 10_000;
    r.take("new");
    expect(r.size).toBeLessThanOrEqual(100);
  });
});

describe("network keys", () => {
  it("groups IPv6 by /64 and unwraps IPv4-mapped addresses", () => {
    expect(networkOf("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(networkOf("2001:0db8:0001:0002:ffff::9")).toBe("2001:db8:1:2::/64");
    expect(networkOf("[2001:db8:1:2::1]")).toBe("2001:db8:1:2::/64");
    expect(networkOf("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(networkOf("192.0.2.1")).toBe("192.0.2.1");
  });

  it("never returns the address itself, and rotates daily", () => {
    let t = 0;
    let seed = 0;
    const keyer = new NetworkKeyer(
      () => t,
      (n) => new Uint8Array(n).fill(++seed),
    );
    const k1 = keyer.key("192.0.2.1");
    expect(k1).not.toContain("192");
    expect(keyer.key("192.0.2.1")).toBe(k1);
    t += 86_400_000;
    expect(keyer.key("192.0.2.1")).not.toBe(k1);
  });

  it("agrees across instances that share a secret", () => {
    const rnd = (n: number) => crypto.getRandomValues(new Uint8Array(n));
    const a = new NetworkKeyer(() => 0, rnd, "shared-secret");
    const b = new NetworkKeyer(() => 0, rnd, "shared-secret");
    const c = new NetworkKeyer(() => 0, rnd, "other-secret");
    expect(a.key("192.0.2.1")).toBe(b.key("192.0.2.1"));
    expect(a.key("192.0.2.1")).not.toBe(c.key("192.0.2.1"));
  });
});

describe("ICE providers", () => {
  it("issues coturn REST credentials that coturn will accept", async () => {
    const provider = coturnIceProvider({
      secret: "s3cret",
      stunUrls: ["stun:turn.example:3478"],
      turnUrls: ["turn:turn.example:3478?transport=udp"],
      now: () => 1_000_000,
      label: () => "room",
    });
    const [stun, turn] = await provider.issue(request);
    expect(stun).toEqual({ urls: ["stun:turn.example:3478"] });
    expect(turn?.username).toBe(`${1000 + 3600}:room`);
    const expected = createHmac("sha1", "s3cret")
      .update(turn?.username as string)
      .digest("base64");
    expect(turn?.credential).toBe(expected);
  });

  it("asks Cloudflare for tagged, one-hour credentials", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const provider = cloudflareIceProvider({
      keyId: "kid",
      apiToken: "tok",
      quotaKey: (r) => `q-${r.roomId}`,
      fetch: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return new Response(
          JSON.stringify({
            iceServers: [
              { urls: ["turn:turn.cloudflare.com:3478"], username: "u", credential: "c" },
            ],
          }),
          { status: 201 },
        );
      }) as typeof fetch,
    });
    const ice = await provider.issue(request);
    expect(seen?.url).toBe(
      "https://rtc.live.cloudflare.com/v1/turn/keys/kid/credentials/generate-ice-servers",
    );
    if (!seen) throw new Error("fetch was not called");
    expect(JSON.parse(seen.init.body as string)).toEqual({
      ttl: 3600,
      customIdentifier: "q-room",
    });
    expect((seen.init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(ice[0]?.username).toBe("u");
  });

  it("rejects malformed Cloudflare responses", async () => {
    const provider = cloudflareIceProvider({
      keyId: "kid",
      apiToken: "tok",
      quotaKey: () => "q",
      fetch: (async () =>
        new Response(
          JSON.stringify({ iceServers: [{ urls: "https://x" }] }),
        )) as unknown as typeof fetch,
    });
    await expect(provider.issue(request)).rejects.toThrow();
  });
});
