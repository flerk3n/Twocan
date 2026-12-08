import { DataSealer, MessageCipher } from "@twocan/crypto";
import { type ControlMessage, toBase64Url } from "@twocan/protocol";
import { describe, expect, it } from "vitest";
import { ControlChannel } from "./control-channel.ts";
import { ReceiverSession } from "./receiver.ts";
import { SenderSession } from "./sender.ts";
import { memorySinks, memoryTransportPair, sendFile, sessionSecrets } from "./test-support.ts";

/**
 * A sender that holds the right keys but does not follow the protocol. The receiver must fail
 * safely: never commit bad data, never write files that were not accepted.
 */
async function rogueSender() {
  const { sender: ss, receiver: rs } = await sessionSecrets();
  const t = memoryTransportPair();
  const control = new ControlChannel(new MessageCipher(ss.ctrl.s2r, ss.ctrl.r2s, "ctrl"), (m) =>
    t.sender.sendControl(m),
  );
  t.sender.connect({
    onControl: () => {},
    onData: () => {},
    onDataDrain: () => {},
    onClose: () => {},
  });
  const sealer = new DataSealer(ss.data.s2r);
  const receiver = new ReceiverSession({ transport: t.receiver, secrets: rs });
  const batchId = toBase64Url(new Uint8Array(16).fill(5));
  const send = (m: ControlMessage) => control.send(m);
  const offer = async (files: { path: string; size: number }[]) => {
    await send({ t: "hello", versions: [1], caps: { folders: true, maxChunk: 65_536 } });
    await send({
      t: "manifest",
      batchId,
      part: 0,
      parts: 1,
      totalFiles: files.length,
      totalBytes: files.reduce((n, f) => n + f.size, 0),
      files: files.map((f, idx) => ({
        idx,
        path: f.path,
        size: f.size,
        mime: "",
        lastModified: 0,
      })),
    });
  };
  const chunk = async (fileIdx: number, chunkIdx: number, data: Uint8Array) =>
    t.sender.sendData(await sealer.seal({ fileIdx, attempt: 0, chunk: chunkIdx }, data));
  return { receiver, send, offer, chunk };
}

const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);

describe("hostile sender", () => {
  it("cannot send data before the receiver accepts", async () => {
    const r = await rogueSender();
    await r.offer([{ path: "a", size: 4 }]);
    await r.receiver.start();
    await r.chunk(0, 0, bytes(4));
    await r.receiver.done();
    expect(r.receiver.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
  });

  it("cannot write a file the receiver did not accept", async () => {
    const r = await rogueSender();
    await r.offer([
      { path: "wanted", size: 4 },
      { path: "unwanted", size: 4 },
    ]);
    await r.receiver.start();
    const sinks = memorySinks();
    await r.receiver.accept(sinks, [0]);
    await r.chunk(1, 0, bytes(4));
    await r.receiver.done();
    expect(r.receiver.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
    expect(sinks.log.committed.size).toBe(0);
  });

  it("cannot get a file committed with a wrong hash", async () => {
    const r = await rogueSender();
    await r.offer([
      { path: "a", size: 4 },
      { path: "b", size: 4 },
    ]);
    await r.receiver.start();
    const sinks = memorySinks();
    await r.receiver.accept(sinks);
    await r.chunk(0, 0, bytes(4));
    await r.send({ t: "file-end", idx: 0, size: 4, blake3: "0".repeat(64) });
    await r.chunk(1, 0, bytes(4, 2));
    // Correct hash of four 0x02 bytes is not needed: `b` is also given a wrong one.
    await r.send({ t: "file-end", idx: 1, size: 4, blake3: "1".repeat(64) });
    await r.send({ t: "bye" });
    await r.receiver.done();
    expect(r.receiver.store.fileState(0)).toEqual({ kind: "failed", code: "E_INTEGRITY" });
    expect(r.receiver.store.phase).toEqual({ kind: "completed", failedFiles: 2 });
    expect(sinks.log.committed.size).toBe(0);
    expect(sinks.log.aborted.sort()).toEqual(["a", "b"]);
  });

  it("cannot send more bytes than the manifest declared", async () => {
    const r = await rogueSender();
    await r.offer([{ path: "a", size: 4 }]);
    await r.receiver.start();
    const sinks = memorySinks();
    await r.receiver.accept(sinks);
    await r.chunk(0, 0, bytes(5));
    await r.receiver.done();
    expect(r.receiver.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
    expect(sinks.log.committed.size).toBe(0);
  });

  it("cannot finish the batch while accepted files are missing", async () => {
    const r = await rogueSender();
    await r.offer([{ path: "a", size: 4 }]);
    await r.receiver.start();
    await r.receiver.accept(memorySinks());
    await r.send({ t: "bye" });
    await r.receiver.done();
    expect(r.receiver.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
  });

  it("cannot lie about manifest totals", async () => {
    const r = await rogueSender();
    await r.send({ t: "hello", versions: [1], caps: { folders: true, maxChunk: 65_536 } });
    await r.send({
      t: "manifest",
      batchId: toBase64Url(new Uint8Array(16)),
      part: 0,
      parts: 1,
      totalFiles: 1,
      totalBytes: 999,
      files: [{ idx: 0, path: "a", size: 4, mime: "", lastModified: 0 }],
    });
    await expect(r.receiver.start()).rejects.toMatchObject({ code: "E_INTEGRITY" });
  });

  it("cannot claim an unsupported protocol version", async () => {
    const r = await rogueSender();
    await r.send({ t: "hello", versions: [99], caps: { folders: true, maxChunk: 65_536 } });
    await expect(r.receiver.start()).rejects.toMatchObject({ code: "E_PROTOCOL_VERSION" });
  });
});

/** A receiver that holds the right keys but does not follow the protocol. */
async function rogueReceiver(
  files = [sendFile("a", new Uint8Array(10)), sendFile("b", new Uint8Array(10))],
  versions = [1],
) {
  const { sender: ss, receiver: rs } = await sessionSecrets();
  const t = memoryTransportPair();
  const control = new ControlChannel(new MessageCipher(rs.ctrl.r2s, rs.ctrl.s2r, "ctrl"), (m) =>
    t.receiver.sendControl(m),
  );
  const fromSender: ControlMessage[] = [];
  const inbound = new ControlChannel(new MessageCipher(rs.ctrl.r2s, rs.ctrl.s2r, "ctrl"), () => {});
  t.receiver.connect({
    onControl: (m) => void inbound.receive(m, (msg) => void fromSender.push(msg)),
    onData: () => {},
    onDataDrain: () => {},
    onClose: () => {},
  });
  const sender = new SenderSession({ transport: t.sender, secrets: ss, files });
  const done = sender.run();
  const send = (m: ControlMessage) => control.send(m);
  await send({ t: "hello", versions, caps: { folders: true, maxChunk: 65_536 } });
  const batchId = async () => {
    for (;;) {
      const m = fromSender.find((x) => x.t === "manifest");
      if (m?.t === "manifest") return m.batchId;
      await new Promise((r) => setImmediate(r));
    }
  };
  return { sender, done, send, batchId };
}

describe("hostile receiver", () => {
  it("cannot select files that are not in the batch", async () => {
    const r = await rogueReceiver();
    await r.send({ t: "accept", batchId: await r.batchId(), files: [0, 5] });
    await r.done;
    expect(r.sender.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
  });

  it("cannot accept a different batch", async () => {
    const r = await rogueReceiver();
    await r.batchId();
    await r.send({ t: "accept", batchId: toBase64Url(new Uint8Array(16).fill(9)), files: "all" });
    await r.done;
    expect(r.sender.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
  });

  it("cannot return more credit than was sent", async () => {
    const r = await rogueReceiver();
    await r.send({ t: "accept", batchId: await r.batchId(), files: "all" });
    await r.send({ t: "credit", bytes: 1 << 20 });
    await r.done;
    expect(r.sender.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
  });

  it("cannot report results for files it did not accept", async () => {
    const r = await rogueReceiver();
    await r.send({ t: "accept", batchId: await r.batchId(), files: [0] });
    await r.send({ t: "file-result", idx: 1, ok: true });
    await r.done;
    expect(r.sender.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
  });
});

describe("protocol version", () => {
  it("is checked on the sender side too", async () => {
    const r = await rogueReceiver(undefined, [99]);
    await r.done;
    expect(r.sender.store.phase).toEqual({ kind: "failed", code: "E_PROTOCOL_VERSION" });
  });
});
