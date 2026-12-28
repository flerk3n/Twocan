import { CHUNK_SIZE } from "@twocan/protocol";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LaneBundle } from "./lanes.ts";
import { ReceiverSession } from "./receiver.ts";
import { ResumableTransport } from "./resume.ts";
import { SenderSession } from "./sender.ts";
import {
  type Faults,
  memorySinks,
  memoryTransportPair,
  sendFile,
  sessionSecrets,
} from "./test-support.ts";

const tick = () => new Promise<void>((r) => setImmediate(r));
const bytes = (n: number, seed: number) =>
  Uint8Array.from({ length: n }, (_, i) => (Math.imul(i + seed, 0x9e3779b1) >>> 24) & 255);

/** Two sessions over connections that break as `faults` says; each break is followed by the next. */
async function pair(faults: Faults[]) {
  const { sender, receiver } = await sessionSecrets();
  const up = { s: new ResumableTransport(), r: new ResumableTransport() };
  let connections = 0;
  let downs = 0;
  let link: ReturnType<typeof memoryTransportPair> | undefined;
  const next = () => {
    link = memoryTransportPair(faults[connections] ?? {});
    const resumed = connections++ > 0;
    up.s.attach(new LaneBundle(link.sender), resumed);
    up.r.attach(new LaneBundle(link.receiver), resumed);
  };
  // Both sides notice; reconnect after the second, a little later, as over a real network.
  const down = () => {
    if (++downs % 2 === 0) void tick().then(tick).then(next);
  };
  up.s.onDown = down;
  up.r.onDown = down;
  next();
  return { sender, receiver, up, count: () => connections, drop: () => link?.sender.drop() };
}

async function transfer(
  faults: Faults[],
  sizes: number[],
  sinkOptions: Parameters<typeof memorySinks>[0] = {},
) {
  const world = await pair(faults);
  const files = sizes.map((n, i) => sendFile(`f${i}`, bytes(n, i)));
  const s = new SenderSession({ transport: world.up.s, secrets: world.sender, files });
  const r = new ReceiverSession({ transport: world.up.r, secrets: world.receiver });
  const sinks = memorySinks(sinkOptions);
  const sent = s.run();
  await r.start();
  await r.accept(sinks);
  await Promise.all([sent, r.done()]);
  return { ...world, s, r, sinks, sizes };
}

function expectIntact(t: Awaited<ReturnType<typeof transfer>>) {
  expect(t.s.store.phase).toEqual({ kind: "completed", failedFiles: 0 });
  expect(t.r.store.phase).toEqual({ kind: "completed", failedFiles: 0 });
  expect(t.sinks.log.aborted).toEqual([]);
  for (const [i, n] of t.sizes.entries())
    expect(Buffer.from(t.sinks.log.committed.get(`f${i}`) ?? []).equals(bytes(n, i))).toBe(true);
  const total = t.sizes.reduce((a, b) => a + b, 0);
  expect(t.s.store.getSnapshot().doneBytes).toBe(total);
  expect(t.r.store.getSnapshot().doneBytes).toBe(total);
}

describe("resuming", () => {
  it("changes nothing on a connection that holds", async () => {
    const t = await transfer([{}], [3 * CHUNK_SIZE + 5, 0, 10]);
    expectIntact(t);
    expect(t.count()).toBe(1);
  });

  it("continues a file where it stopped, over several drops", async () => {
    const at = (chunks: number) => ({ closeAfterDataBytes: chunks * CHUNK_SIZE });
    const t = await transfer([at(20), at(1), at(33), {}], [100 * CHUNK_SIZE + 7, 5]);
    expectIntact(t);
    expect(t.count()).toBe(4);
  });

  it("survives any pattern of drops, delays and slow disks", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            closeAfterDataBytes: fc.integer({ min: 1, max: 40 * CHUNK_SIZE }),
            controlLag: fc.integer({ min: 0, max: 4 }),
            dataLag: fc.integer({ min: 0, max: 2 }),
          }),
          { maxLength: 6 },
        ),
        fc.array(fc.integer({ min: 0, max: 30 * CHUNK_SIZE }), { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 0, max: 2 }),
        async (drops, sizes, writeDelay) => {
          expectIntact(await transfer([...drops, {}], sizes, { writeDelay }));
        },
      ),
      { numRuns: 40 },
    );
  }, 60_000);

  it("keeps only unconfirmed messages", async () => {
    const t = await transfer([{}], [400 * CHUNK_SIZE], { keep: false });
    await t.up.s.delivered();
    const outbox = (t.up.s as unknown as { data: { kept: Map<number, unknown> } }).data;
    expect(outbox.kept.size).toBeLessThan(17);
  });

  it("delivers a decision made while the connection was down", async () => {
    const world = await pair([{}, {}]);
    const s = new SenderSession({
      transport: world.up.s,
      secrets: world.sender,
      files: [sendFile("f0", bytes(CHUNK_SIZE * 3, 0))],
    });
    const r = new ReceiverSession({ transport: world.up.r, secrets: world.receiver });
    const sent = s.run();
    await r.start();
    world.drop();
    const sinks = memorySinks();
    await r.accept(sinks);
    await Promise.all([sent, r.done()]);
    expect(sinks.log.committed.size).toBe(1);
  });

  it("ends the session when nobody reconnects", async () => {
    const world = await pair([{ closeAfterDataBytes: 3 * CHUNK_SIZE }]);
    world.up.s.onDown = undefined;
    world.up.r.onDown = undefined;
    const s = new SenderSession({
      transport: world.up.s,
      secrets: world.sender,
      files: [sendFile("f0", bytes(CHUNK_SIZE * 30, 0))],
    });
    const r = new ReceiverSession({ transport: world.up.r, secrets: world.receiver });
    const sinks = memorySinks();
    const sent = s.run();
    await r.start();
    await r.accept(sinks);
    await Promise.all([sent, r.done()]);
    expect(r.store.phase).toEqual({ kind: "failed", code: "E_PEER_LEFT" });
    expect(sinks.log.aborted).toEqual(["f0"]);
  });

  it("closes on counts that cannot be true", () => {
    const { sender, receiver } = memoryTransportPair();
    const t = new ResumableTransport();
    let closed = 0;
    t.attach(sender, false);
    t.connect({ onControl() {}, onData() {}, onDataDrain() {}, onClose: () => closed++ });
    receiver.connect({ onControl() {}, onData() {}, onDataDrain() {}, onClose() {} });
    // Confirms a control message that was never sent.
    sender.deliver((h) => h.onData(Uint8Array.from([4, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0])));
    expect(closed).toBe(1);
  });
});
