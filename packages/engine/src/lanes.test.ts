import { CHUNK_SIZE } from "@twocan/protocol";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LANE_HIGH_WATER, LANE_LOW_WATER, LaneBundle, type LaneLink } from "./lanes.ts";
import { ReceiverSession } from "./receiver.ts";
import { SenderSession } from "./sender.ts";
import { memorySinks, memoryTransportPair, sendFile, sessionSecrets } from "./test-support.ts";

type Handlers = Parameters<LaneLink["connect"]>[0];
const tick = () => new Promise<void>((r) => setImmediate(r));

/** An in-memory lane. `lag` is how many macrotasks each message takes to arrive. */
class MemoryLane implements LaneLink {
  peer!: MemoryLane;
  bufferedAmount = 0;
  sentBytes = 0;
  peakBuffered = 0;
  private handlers?: Handlers;
  private readonly queue: Uint8Array[] = [];
  private pumping = false;
  private dead = false;

  constructor(private readonly lag: number) {}

  connect(handlers: Handlers): void {
    this.handlers = handlers;
  }
  send(message: Uint8Array): void {
    if (this.dead) return;
    this.queue.push(new Uint8Array(message));
    this.bufferedAmount += message.byteLength;
    this.sentBytes += message.byteLength;
    this.peakBuffered = Math.max(this.peakBuffered, this.bufferedAmount);
    if (!this.pumping) void this.run();
  }
  private async run() {
    this.pumping = true;
    while (this.queue.length > 0) {
      for (let i = 0; i <= this.lag; i++) await tick();
      if (this.dead) return;
      const m = this.queue.shift() as Uint8Array;
      const before = this.bufferedAmount;
      this.bufferedAmount -= m.byteLength;
      this.peer.handlers?.onMessage(m);
      if (before > LANE_LOW_WATER && this.bufferedAmount <= LANE_LOW_WATER)
        this.handlers?.onDrain();
    }
    this.pumping = false;
  }
  /** The connection dies; everything queued is lost. */
  die(): void {
    for (const side of [this, this.peer]) {
      if (side.dead) continue;
      side.dead = true;
      side.queue.length = 0;
      queueMicrotask(() => side.handlers?.onClose());
    }
  }
  close(): void {
    this.die();
  }
}

function lanePair(lag: number) {
  const a = new MemoryLane(lag);
  const b = new MemoryLane(lag);
  a.peer = b;
  b.peer = a;
  return [a, b] as const;
}

const random = (n: number) => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65_536)
    crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65_536)));
  return out;
};

async function session(sizes: number[], options: { wrapReceiver?: boolean } = {}) {
  const { sender: ss, receiver: rs } = await sessionSecrets();
  // Slow enough that extra lanes have something to do.
  const t = memoryTransportPair({ dataLag: 4 });
  const out = new LaneBundle(t.sender);
  const into = new LaneBundle(t.receiver);
  const files = sizes.map((n, i) => sendFile(`f${i}`, random(n)));
  const sender = new SenderSession({ transport: out, secrets: ss, files });
  const receiver = new ReceiverSession({
    transport: options.wrapReceiver === false ? t.receiver : into,
    secrets: rs,
  });
  const sinks = memorySinks();
  const senderDone = sender.run();
  await receiver.start();
  const run = async () => {
    await receiver.accept(sinks);
    await Promise.all([senderDone, receiver.done()]);
  };
  const check = async () => {
    expect(sender.store.phase).toEqual({ kind: "completed", failedFiles: 0 });
    expect(receiver.store.phase).toEqual({ kind: "completed", failedFiles: 0 });
    for (const f of files) {
      // Buffer.equals: a deep comparison of megabytes takes seconds.
      const got = sinks.log.committed.get(f.path);
      expect(got && Buffer.from(got).equals(await f.source.read(0, f.size)), f.path).toBe(true);
    }
  };
  const join = (lag: number) => {
    const [a, b] = lanePair(lag);
    out.addLane(a);
    into.addLane(b);
    return a;
  };
  return { out, into, sender, receiver, transport: t, run, check, join };
}

describe("lanes", () => {
  it("changes nothing on the wire until a lane joins, so an older peer still works", async () => {
    const s = await session([300_000, 0, 70_000], { wrapReceiver: false });
    await s.run();
    await s.check();
  });

  it("delivers files intact over lanes of very different speeds", async () => {
    const s = await session([6 * 1024 * 1024 + 11, 0, 1, 900_000]);
    const lanes = [2, 3, 5, 9].map((lag) => s.join(lag));
    await s.run();
    await s.check();
    expect(lanes.filter((l) => l.sentBytes > 0).length).toBeGreaterThan(1);
    for (const l of lanes) {
      expect(l.peakBuffered).toBeLessThan(LANE_HIGH_WATER + 2 * CHUNK_SIZE);
    }
    // The emptiest lane gets the next frame, so the quick one ends up carrying more.
    expect(lanes[0]?.sentBytes).toBeGreaterThan(lanes[3]?.sentBytes as number);
  });

  it("lets a lane join while data is already moving", async () => {
    // Longer than the primary's own queue, which was filled before the lane existed.
    const s = await session([14 * 1024 * 1024]);
    const running = s.run();
    while (s.transport.sender.deliveredDataBytes < 1024 * 1024) await tick();
    const lane = s.join(1);
    await running;
    await s.check();
    expect(lane.sentBytes).toBeGreaterThan(0);
  });

  it("sends a dead lane's frames again on the others", async () => {
    const s = await session([8 * 1024 * 1024]);
    const slow = s.join(6);
    s.join(1);
    const running = s.run();
    while (slow.sentBytes < 2 * CHUNK_SIZE) await tick();
    slow.die();
    await running;
    await s.check();
    expect(s.out.laneCount).toBe(2);
  });

  it("falls back to the primary when every extra lane dies", async () => {
    const s = await session([6 * 1024 * 1024]);
    const lanes = [s.join(3), s.join(5)];
    const running = s.run();
    while (lanes.some((l) => l.sentBytes < CHUNK_SIZE)) await tick();
    for (const l of lanes) l.die();
    await running;
    await s.check();
    expect(s.out.laneCount).toBe(1);
  });

  it("ends the session when the primary dies, whatever the lanes do", async () => {
    const s = await session([20 * 1024 * 1024]);
    s.join(1);
    const running = s.run();
    while (s.transport.sender.deliveredDataBytes < CHUNK_SIZE) await tick();
    s.transport.sender.drop();
    await running;
    expect(s.receiver.store.phase).toEqual({ kind: "failed", code: "E_PEER_LEFT" });
  });

  it("survives any mix of lane speeds, joins and deaths", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            lag: fc.integer({ min: 0, max: 7 }),
            joinAt: fc.integer({ min: 0, max: 40 }),
            dieAt: fc.option(fc.integer({ min: 0, max: 60 }), { nil: undefined }),
          }),
          { maxLength: 5 },
        ),
        fc.array(fc.integer({ min: 0, max: 500_000 }), { minLength: 1, maxLength: 5 }),
        async (plan, sizes) => {
          const s = await session(sizes);
          const running = s.run();
          const chaos = plan.map(async ({ lag, joinAt, dieAt }) => {
            for (let i = 0; i < joinAt; i++) await tick();
            const lane = s.join(lag);
            if (dieAt === undefined) return;
            for (let i = 0; i < dieAt; i++) await tick();
            lane.die();
          });
          await Promise.all([running, ...chaos]);
          await s.check();
        },
      ),
      { numRuns: 40 },
    );
  }, 30_000);

  it("closes on malformed or impossible lane messages", async () => {
    const seq = (n: number) => new Uint8Array([2, 0, 0, 0, 0, 0, n, 1, 1]);
    const bad: [string, Uint8Array][] = [
      ["an unwrapped frame on an extra lane", new Uint8Array([1, 1, 0, 0])],
      ["a truncated wrapper", new Uint8Array([2, 0, 0])],
      ["a confirmation for frames never sent", new Uint8Array([3, 0, 0, 0, 0, 0, 9])],
    ];
    for (const [name, message] of bad) {
      const t = memoryTransportPair();
      const bundle = new LaneBundle(t.receiver);
      let closed = 0;
      const got: Uint8Array[] = [];
      bundle.connect({
        onControl() {},
        onData: (f) => got.push(f),
        onDataDrain() {},
        onClose: () => closed++,
      });
      const [a, b] = lanePair(0);
      bundle.addLane(b);
      a.send(seq(0));
      a.send(seq(0)); // A repeat is dropped, not an error.
      a.send(message);
      for (let i = 0; i < 6; i++) await tick();
      expect(got, name).toHaveLength(1);
      expect(closed, name).toBe(1);
    }
  });
});
