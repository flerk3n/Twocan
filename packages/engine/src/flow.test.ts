import { CHUNK_SIZE, CREDIT_WINDOW_BYTES } from "@twocan/protocol";
import { describe, expect, it } from "vitest";
import { chunkCount } from "./common.ts";
import { ReceiverSession } from "./receiver.ts";
import { SenderSession } from "./sender.ts";
import {
  memorySinks,
  memoryTransportPair,
  sessionSecrets,
  syntheticSource,
} from "./test-support.ts";
import type { Clock, SinkFactory } from "./types.ts";

/** A clock that moves 1 ms every time it is read, so every timed step registers. */
const steppingClock = (): Clock => {
  let t = 0;
  return { now: () => ++t };
};

async function run(size: number, sinks: SinkFactory) {
  const { sender: ss, receiver: rs } = await sessionSecrets();
  const t = memoryTransportPair();
  const files = [{ path: "a.bin", size, mime: "", lastModified: 0, source: syntheticSource(3) }];
  const sender = new SenderSession({
    transport: t.sender,
    secrets: ss,
    files,
    clock: steppingClock(),
  });
  const receiver = new ReceiverSession({
    transport: t.receiver,
    secrets: rs,
    clock: steppingClock(),
  });
  const senderDone = sender.run();
  await receiver.start();
  await receiver.accept(sinks);
  await Promise.all([senderDone, receiver.done()]);
  return { sender, receiver };
}

describe("flow numbers for the diagnostics readout", () => {
  it("account for every byte and chunk once the transfer is done", async () => {
    const size = 3 * CHUNK_SIZE + 17;
    const { sender, receiver } = await run(size, memorySinks());
    const s = sender.flow();
    expect(s.sentBytes).toBe(size);
    expect(s.inFlight).toBe(0);
    expect(s.window).toBe(CREDIT_WINDOW_BYTES);
    expect(s.timeIn.reading).toBeGreaterThan(0);
    expect(s.timeIn.encrypting).toBeGreaterThan(0);
    const r = receiver.flow();
    expect(r).toMatchObject({ queued: 0, writtenBytes: size, chunks: chunkCount(size) });
    expect(r.decryptMs).toBeGreaterThan(0);
    expect(r.writeMs).toBeGreaterThan(0);
  });

  it("show the sender waiting on the receiver when writes are slow", async () => {
    const size = CREDIT_WINDOW_BYTES + 8 * CHUNK_SIZE;
    const { sender } = await run(size, memorySinks({ writeDelay: 40, keep: false }));
    expect(sender.flow().timeIn.receiver).toBeGreaterThan(0);
  });

  it("stop the clock when the transfer ends", async () => {
    const { sender } = await run(CHUNK_SIZE, memorySinks());
    expect(sender.flow().timeIn).toEqual(sender.flow().timeIn);
  });
});
