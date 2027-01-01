import { CHUNK_SIZE, CREDIT_WINDOW_BYTES } from "@twocan/protocol";
import { describe, expect, it, vi } from "vitest";
import { ReceiverSession } from "./receiver.ts";
import { SenderSession } from "./sender.ts";
import {
  type Faults,
  memorySinks,
  memoryTransportPair,
  sendFile,
  sessionSecrets,
  syntheticBytes,
  syntheticSource,
} from "./test-support.ts";
import type { SendFile, SinkFactory } from "./types.ts";

const random = (n: number) => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65_536)
    crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65_536)));
  return out;
};

async function setup(files: SendFile[], faults: Faults = {}) {
  const { sender: ss, receiver: rs } = await sessionSecrets();
  const t = memoryTransportPair(faults);
  const sender = new SenderSession({ transport: t.sender, secrets: ss, files });
  const receiver = new ReceiverSession({ transport: t.receiver, secrets: rs });
  const senderDone = sender.run();
  return { sender, receiver, senderDone, transport: t };
}

async function transfer(
  files: SendFile[],
  sinks: SinkFactory = memorySinks(),
  faults: Faults = {},
) {
  const s = await setup(files, faults);
  const offer = await s.receiver.start();
  await s.receiver.accept(sinks);
  await Promise.all([s.senderDone, s.receiver.done()]);
  return { ...s, offer };
}

describe("transfers", () => {
  it("sends one file intact", async () => {
    const data = random(200_000);
    const sinks = memorySinks();
    const { sender, receiver } = await transfer([sendFile("a.bin", data)], sinks);
    expect(sender.store.phase).toEqual({ kind: "completed", failedFiles: 0 });
    expect(receiver.store.phase).toEqual({ kind: "completed", failedFiles: 0 });
    expect(sinks.log.committed.get("a.bin")).toEqual(data);
    expect(sender.store.getSnapshot().doneBytes).toBe(data.length);
    expect(receiver.store.getSnapshot().doneBytes).toBe(data.length);
  });

  it("shows both sides that a file is being saved, until it really is", async () => {
    const inner = memorySinks();
    let save = () => {};
    const slow: SinkFactory = {
      async open(file) {
        const sink = await inner.open(file);
        const saved = new Promise<void>((resolve) => {
          save = resolve;
        });
        return { ...sink, commit: () => saved.then(() => sink.commit()) };
      },
    };
    const size = 3 * CHUNK_SIZE + 9;
    const s = await setup([sendFile("a.bin", random(size))]);
    await s.receiver.start();
    await s.receiver.accept(slow);
    for (const side of [s.sender, s.receiver]) {
      await vi.waitFor(() => expect(side.store.getSnapshot().savingFile).toBe(0));
      expect(side.store.fileState(0)).toEqual({ kind: "saving" });
      expect(side.store.getSnapshot()).toMatchObject({ doneBytes: size, filesDone: 0 });
    }
    save();
    await Promise.all([s.senderDone, s.receiver.done()]);
    for (const side of [s.sender, s.receiver]) {
      expect(side.store.getSnapshot()).toMatchObject({ savingFile: null, filesDone: 1 });
      expect(side.store.fileState(0)).toEqual({
        kind: "done",
        blake3: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    }
  });

  it("handles empty files, exact chunk multiples, odd sizes and folders", async () => {
    const sizes = [0, 1, CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1, 2 * CHUNK_SIZE, 0, 3];
    const files = sizes.map((n, i) => sendFile(`dir ${i % 2}/file-${i}.bin`, random(n)));
    const sinks = memorySinks();
    const { receiver, offer } = await transfer(files, sinks);
    expect(offer.totalFiles).toBe(sizes.length);
    expect(receiver.store.phase).toEqual({ kind: "completed", failedFiles: 0 });
    for (const [i, f] of files.entries()) {
      const data = await f.source.read(0, f.size);
      expect(sinks.log.committed.get(`dir ${i % 2}/file-${i}.bin`)).toEqual(data);
    }
  });

  it("sanitizes hostile and duplicate names before anything is written", async () => {
    const files = [
      sendFile("../../etc/passwd", random(10)),
      sendFile("report.pdf", random(10)),
      sendFile("REPORT.pdf", random(10)),
      sendFile("invoice\u202efdp.exe", random(10)),
    ];
    const sinks = memorySinks();
    const { offer } = await transfer(files, sinks);
    expect(offer.files.map((f) => f.segments.join("/"))).toEqual([
      "_/_/etc/passwd",
      "report.pdf",
      "REPORT (1).pdf",
      "invoicefdp.exe",
    ]);
    expect([...sinks.log.committed.keys()].sort()).toEqual(
      ["_/_/etc/passwd", "REPORT (1).pdf", "invoicefdp.exe", "report.pdf"].sort(),
    );
  });

  it("transfers many small files", async () => {
    const files = Array.from({ length: 300 }, (_, i) => sendFile(`f/${i}.txt`, random(i)));
    const sinks = memorySinks();
    const { receiver } = await transfer(files, sinks);
    expect(receiver.store.getSnapshot().filesDone).toBe(300);
    expect(sinks.log.committed.size).toBe(300);
  });

  it("pages large manifests", async () => {
    const files = Array.from({ length: 2500 }, (_, i) => sendFile(`many/${i}`, new Uint8Array(0)));
    const { offer, receiver } = await transfer(files);
    expect(offer.totalFiles).toBe(2500);
    expect(receiver.store.getSnapshot().filesDone).toBe(2500);
  });

  it("works when control messages arrive late relative to data", async () => {
    const data = random(5 * CHUNK_SIZE + 17);
    const sinks = memorySinks();
    const { receiver } = await transfer([sendFile("a", data), sendFile("b", random(0))], sinks, {
      controlLag: 50,
    });
    expect(receiver.store.phase.kind).toBe("completed");
    expect(sinks.log.committed.get("a")).toEqual(data);
  });

  it("sends only the accepted subset", async () => {
    const files = [sendFile("a", random(5)), sendFile("b", random(5)), sendFile("c", random(5))];
    const s = await setup(files);
    await s.receiver.start();
    const sinks = memorySinks();
    await s.receiver.accept(sinks, [0, 2]);
    await Promise.all([s.senderDone, s.receiver.done()]);
    expect([...sinks.log.committed.keys()].sort()).toEqual(["a", "c"]);
    expect(s.receiver.store.fileState(1).kind).toBe("skipped");
    expect(s.sender.store.phase.kind).toBe("completed");
  });
});

describe("consent", () => {
  it("writes nothing before accept, and nothing at all on decline", async () => {
    const s = await setup([sendFile("a", random(100))]);
    await s.receiver.start();
    expect(s.transport.sender.dataFramesSent).toBe(0);
    await s.receiver.decline();
    await s.senderDone;
    expect(s.sender.store.phase.kind).toBe("declined");
    expect(s.receiver.store.phase.kind).toBe("declined");
    expect(s.transport.sender.dataFramesSent).toBe(0);
  });
});

describe("failures", () => {
  it("rejects a corrupted data frame and discards the partial file", async () => {
    const sinks = memorySinks();
    const { sender, receiver } = await transfer([sendFile("a", random(4 * CHUNK_SIZE))], sinks, {
      corruptDataFrame: 2,
    });
    expect(receiver.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
    expect(sender.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
    expect(sinks.log.committed.size).toBe(0);
    expect(sinks.log.aborted).toEqual(["a"]);
  });

  it("rejects a corrupted control message", async () => {
    const s = await setup([sendFile("a", random(10))], { corruptControl: 1 });
    await expect(s.receiver.start()).rejects.toMatchObject({ code: "E_INTEGRITY" });
    await s.senderDone;
    expect(s.sender.store.phase).toEqual({ kind: "failed", code: "E_INTEGRITY" });
  });

  it("refuses to talk with mismatched keys", async () => {
    const { sender: ss } = await sessionSecrets();
    const { receiver: other } = await sessionSecrets();
    const t = memoryTransportPair();
    const sender = new SenderSession({
      transport: t.sender,
      secrets: ss,
      files: [sendFile("a", random(1))],
    });
    const receiver = new ReceiverSession({ transport: t.receiver, secrets: other });
    const done = sender.run();
    await expect(receiver.start()).rejects.toMatchObject({ code: "E_INTEGRITY" });
    await done;
    expect(sender.store.phase.kind).toBe("failed");
  });

  it("skips a source file that changes mid-transfer and finishes the rest", async () => {
    const changing: SendFile = {
      path: "changing.mov",
      size: 6 * CHUNK_SIZE,
      mime: "video/quicktime",
      lastModified: 0,
      source: syntheticSource(1, { failAtOffset: 3 * CHUNK_SIZE }),
    };
    const after = random(1000);
    const sinks = memorySinks();
    const { sender, receiver } = await transfer(
      [sendFile("before", random(10)), changing, sendFile("after", after)],
      sinks,
    );
    expect(receiver.store.phase).toEqual({ kind: "completed", failedFiles: 1 });
    expect(sender.store.phase).toEqual({ kind: "completed", failedFiles: 1 });
    expect(receiver.store.fileState(1)).toEqual({ kind: "failed", code: "E_SOURCE_CHANGED" });
    expect(sinks.log.aborted).toEqual(["changing.mov"]);
    expect(sinks.log.committed.get("after")).toEqual(after);
  });

  it("reports a full disk for one file and continues with the next", async () => {
    const quota = new DOMException("disk full", "QuotaExceededError");
    const sinks = memorySinks({
      failWriteFor: (f) => (f.segments.at(-1) === "big" ? quota : undefined),
    });
    const small = random(100);
    const { sender, receiver } = await transfer(
      [sendFile("big", random(40 * CHUNK_SIZE)), sendFile("small", small)],
      sinks,
    );
    expect(receiver.store.fileState(0)).toEqual({ kind: "failed", code: "E_DISK_FULL" });
    expect(sender.store.fileState(0)).toEqual({ kind: "failed", code: "E_DISK_FULL" });
    expect(sinks.log.committed.get("small")).toEqual(small);
    expect(receiver.store.phase).toEqual({ kind: "completed", failedFiles: 1 });
  });

  it("reports the peer leaving mid-transfer", async () => {
    const sinks = memorySinks();
    const { sender, receiver } = await transfer([sendFile("a", random(20 * CHUNK_SIZE))], sinks, {
      closeAfterDataBytes: 5 * CHUNK_SIZE,
    });
    expect(sender.store.phase).toEqual({ kind: "failed", code: "E_PEER_LEFT" });
    expect(receiver.store.phase).toEqual({ kind: "failed", code: "E_PEER_LEFT" });
    expect(sinks.log.committed.size).toBe(0);
    expect(sinks.log.aborted).toEqual(["a"]);
  });

  it("lets the sender cancel mid-transfer", async () => {
    // Larger than the credit window, so the file cannot finish before the cancel arrives.
    const big: SendFile = {
      path: "a",
      size: 4 * CREDIT_WINDOW_BYTES,
      mime: "",
      lastModified: 0,
      source: syntheticSource(3),
    };
    const s = await setup([big]);
    await s.receiver.start();
    const sinks = memorySinks();
    await s.receiver.accept(sinks);
    await new Promise<void>((resolve) => {
      const off = s.receiver.store.subscribe(() => {
        if (s.receiver.store.getSnapshot().doneBytes > 0) {
          off();
          resolve();
        }
      });
    });
    s.sender.cancel();
    await Promise.all([s.senderDone, s.receiver.done()]);
    expect(s.sender.store.phase).toEqual({ kind: "cancelled", by: "local" });
    expect(s.receiver.store.phase).toEqual({ kind: "cancelled", by: "peer" });
    expect(sinks.log.committed.size).toBe(0);
  });

  it("lets the receiver cancel mid-transfer", async () => {
    const s = await setup([sendFile("a", random(30 * CHUNK_SIZE))]);
    await s.receiver.start();
    await s.receiver.accept(memorySinks());
    s.receiver.cancel();
    await Promise.all([s.senderDone, s.receiver.done()]);
    expect(s.receiver.store.phase).toEqual({ kind: "cancelled", by: "local" });
    expect(s.sender.store.phase).toEqual({ kind: "cancelled", by: "peer" });
  });
});

describe("abort", () => {
  it("ends both sides with the given reason", async () => {
    const s = await setup([sendFile("a", random(10))]);
    await s.receiver.start();
    s.receiver.abort("E_RELAY_TOO_LARGE");
    await Promise.all([s.senderDone, s.receiver.done()]);
    expect(s.receiver.store.phase).toEqual({ kind: "failed", code: "E_RELAY_TOO_LARGE" });
    expect(s.sender.store.phase).toEqual({ kind: "failed", code: "E_RELAY_TOO_LARGE" });
  });

  it("works from the sender side too", async () => {
    const s = await setup([sendFile("a", random(10))]);
    const offer = s.receiver.start();
    s.sender.abort("E_RELAY_TOO_LARGE");
    await expect(offer).rejects.toMatchObject({ code: "E_RELAY_TOO_LARGE" });
    await s.senderDone;
    expect(s.sender.store.phase).toEqual({ kind: "failed", code: "E_RELAY_TOO_LARGE" });
  });
});

describe("flow control", () => {
  it("never has more than the credit window in flight when the disk is slow", async () => {
    const size = 64 * 1024 * 1024;
    const file: SendFile = {
      path: "slow",
      size,
      mime: "",
      lastModified: 0,
      source: syntheticSource(7),
    };
    let written = 0;
    let peakUnwritten = 0;
    const t0 = { sent: 0 };
    const sinks: SinkFactory = {
      async open() {
        return {
          async write(chunk) {
            await new Promise<void>((r) => setImmediate(r));
            await new Promise<void>((r) => setImmediate(r));
            written += chunk.length;
          },
          async commit() {},
          async abort() {},
        };
      },
    };
    const s = await setup([file]);
    const origSend = s.transport.sender.sendData.bind(s.transport.sender);
    s.transport.sender.sendData = (frame) => {
      t0.sent += frame.byteLength - 30;
      peakUnwritten = Math.max(peakUnwritten, t0.sent - written);
      origSend(frame);
    };
    await s.receiver.start();
    await s.receiver.accept(sinks);
    await Promise.all([s.senderDone, s.receiver.done()]);
    expect(s.receiver.store.phase.kind).toBe("completed");
    expect(written).toBe(size);
    expect(peakUnwritten).toBeLessThanOrEqual(CREDIT_WINDOW_BYTES + CHUNK_SIZE);
  });
});

describe("large transfers", () => {
  const gib = Number(process.env.TWOCAN_LARGE_GIB ?? "1");

  it(`moves ${gib} GiB with flat memory`, { timeout: 600_000 }, async () => {
    const size = gib * 1024 * 1024 * 1024;
    const file: SendFile = {
      path: "big.img",
      size,
      mime: "",
      lastModified: 0,
      source: syntheticSource(42),
    };
    let checked = 0;
    let mismatch = false;
    const sinks: SinkFactory = {
      async open() {
        return {
          async write(chunk) {
            const expected = syntheticBytes(42, checked, Math.min(chunk.length, 64));
            if (!chunk.subarray(0, expected.length).every((b, i) => b === expected[i]))
              mismatch = true;
            checked += chunk.length;
          },
          async commit() {},
          async abort() {},
        };
      },
    };
    const before = process.memoryUsage();
    let peak = 0;
    const s = await setup([file]);
    const off = s.receiver.store.subscribe(() => {
      const m = process.memoryUsage();
      peak = Math.max(peak, m.heapUsed + m.arrayBuffers - (before.heapUsed + before.arrayBuffers));
    });
    await s.receiver.start();
    const t = performance.now();
    await s.receiver.accept(sinks);
    await Promise.all([s.senderDone, s.receiver.done()]);
    off();
    const secs = (performance.now() - t) / 1000;
    console.log(
      `${gib} GiB in ${secs.toFixed(1)} s (${(size / 1e6 / secs).toFixed(0)} MB/s), peak growth ${(peak / 1e6).toFixed(1)} MB`,
    );
    expect(s.receiver.store.phase).toEqual({ kind: "completed", failedFiles: 0 });
    expect(checked).toBe(size);
    expect(mismatch).toBe(false);
    expect(peak).toBeLessThan(64 * 1024 * 1024);
  });
});
