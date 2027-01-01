import { deriveBatchSecrets } from "@twocan/crypto";
import { CHUNK_SIZE } from "@twocan/protocol";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BatchedTransport } from "./batches.ts";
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
import type { TransportHandlers } from "./types.ts";

const tick = () => new Promise<void>((r) => setImmediate(r));
const bytes = (n: number, seed: number) =>
  Uint8Array.from({ length: n }, (_, i) => (Math.imul(i + seed, 0x9e3779b1) >>> 24) & 255);

/** Both ends of a connection that breaks as `faults` says and comes back, as in the app. */
async function world(faults: Faults[]) {
  const secrets = await sessionSecrets();
  const up = { s: new ResumableTransport(), r: new ResumableTransport() };
  let connections = 0;
  let downs = 0;
  const next = () => {
    const link = memoryTransportPair(faults[connections] ?? {});
    const resumed = connections++ > 0;
    up.s.attach(new LaneBundle(link.sender), resumed);
    up.r.attach(new LaneBundle(link.receiver), resumed);
  };
  const down = () => {
    if (++downs % 2 === 0) void tick().then(tick).then(next);
  };
  up.s.onDown = down;
  up.r.onDown = down;
  next();
  const s = new BatchedTransport(up.s);
  const r = new BatchedTransport(up.r);
  const start = async (batch: number, sizes: number[]) => {
    const files = sizes.map((n, i) => sendFile(`b${batch}/f${i}`, bytes(n, batch * 100 + i)));
    return {
      sizes,
      sender: async () =>
        new SenderSession({
          transport: s.next(),
          secrets: await deriveBatchSecrets(secrets.sender, batch),
          files,
        }),
      receiver: async () =>
        new ReceiverSession({
          transport: r.next(),
          secrets: await deriveBatchSecrets(secrets.receiver, batch),
        }),
    };
  };
  return { start, s, r };
}

describe("several batches on one connection", () => {
  it("delivers each one intact, through drops and delays, whichever side is ready first", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            closeAfterDataBytes: fc.integer({ min: 1, max: 30 * CHUNK_SIZE }),
            controlLag: fc.integer({ min: 0, max: 4 }),
            dataLag: fc.integer({ min: 0, max: 2 }),
          }),
          { maxLength: 4 },
        ),
        fc.array(
          fc.record({
            sizes: fc.array(fc.integer({ min: 0, max: 12 * CHUNK_SIZE }), {
              minLength: 1,
              maxLength: 4,
            }),
            senderFirst: fc.boolean(),
            /** The receiver's disk fails on this file, so its data is still coming when it is over. */
            bad: fc.option(fc.integer({ min: 0, max: 3 })),
          }),
          { minLength: 2, maxLength: 4 },
        ),
        async (drops, batches) => {
          const w = await world([...drops, { controlLag: 2 }]);
          for (const [n, { sizes, senderFirst, bad }] of batches.entries()) {
            const b = await w.start(n, sizes);
            const sinks = memorySinks({
              failWriteFor: (f) => (f.idx === bad ? new Error("disk") : undefined),
            });
            const receive = async () => {
              const r = await b.receiver();
              await r.start();
              await r.accept(sinks);
              await r.done();
              return r;
            };
            const send = async () => {
              const s = await b.sender();
              await s.run();
              return s;
            };
            const order = senderFirst ? [send, receive] : [receive, send];
            const running = order.map((f) => f());
            await Promise.all(running);
            const failed = bad !== null && (sizes[bad] ?? 0) > 0 ? 1 : 0;
            for (const session of await Promise.all(running))
              expect(session.store.phase).toEqual({ kind: "completed", failedFiles: failed });
            for (const [i, size] of sizes.entries()) {
              if (i === bad && size > 0) continue;
              const got = sinks.log.committed.get(`b${n}/f${i}`) ?? new Uint8Array(1);
              expect(Buffer.from(got).equals(bytes(size, n * 100 + i))).toBe(true);
            }
          }
        },
      ),
      { numRuns: 40 },
    );
  }, 60_000);

  const handlers = (log: string[]): TransportHandlers => ({
    onControl: (m) => log.push(`control ${m.length}`),
    onData: (m) => log.push(`data ${m.length}`),
    onDataDrain() {},
    onClose: () => log.push("closed"),
  });

  it("sends nothing unusual while there is only one batch", async () => {
    const link = memoryTransportPair();
    const log: string[] = [];
    link.receiver.connect(handlers(log));
    const t = new BatchedTransport(link.sender).next();
    t.connect(handlers([]));
    t.sendControl(new Uint8Array(30));
    t.sendData(new Uint8Array(40));
    await tick();
    await tick();
    expect(log.sort()).toEqual(["control 30", "data 40"]);
  });

  it("drops what an ended batch still tries to send", async () => {
    const link = memoryTransportPair();
    const log: string[] = [];
    link.receiver.connect(handlers(log));
    const batches = new BatchedTransport(link.sender);
    const first = batches.next();
    first.connect(handlers([]));
    batches.next();
    first.sendControl(new Uint8Array(30));
    await tick();
    await tick();
    expect(log.sort()).toEqual(["control 5", "data 5"]);
  });

  it.each([
    ["skips a batch", [6, 0, 0, 0, 2]],
    ["repeats a batch", [6, 0, 0, 0, 0]],
    ["is not a mark", [7, 0, 0, 0, 1]],
  ])("closes on a mark that %s", (_, mark) => {
    const link = memoryTransportPair();
    const log: string[] = [];
    const batches = new BatchedTransport(link.sender);
    batches.next().connect(handlers(log));
    link.sender.deliver((h) => h.onControl(Uint8Array.from(mark)));
    expect(log).toEqual(["closed"]);
    // And a batch opened after that ends at once instead of waiting for ever.
    const later: string[] = [];
    batches.next().connect(handlers(later));
    expect(later).toEqual(["closed"]);
  });

  it("closes on marks that run ahead, and on file data nobody asked for", () => {
    for (const messages of [
      [Uint8Array.of(6, 0, 0, 0, 1), Uint8Array.of(6, 0, 0, 0, 2)],
      [Uint8Array.of(6, 0, 0, 0, 1), new Uint8Array(40)],
    ]) {
      const link = memoryTransportPair();
      const log: string[] = [];
      new BatchedTransport(link.sender).next().connect(handlers(log));
      for (const m of messages) link.sender.deliver((h) => h.onData(m));
      expect(log).toEqual(["closed"]);
    }
  });
});
