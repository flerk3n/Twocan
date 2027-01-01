import {
  type BatchSecrets,
  createFileHasher,
  DataSealer,
  MessageCipher,
  randomBytes,
} from "@twocan/crypto";
import {
  BATCH_ID_BYTES,
  CHUNK_SIZE,
  type ControlMessage,
  CREDIT_WINDOW_BYTES,
  type ErrorCode,
  MAX_CONTROL_MESSAGE_BYTES,
  MAX_MANIFEST_PAGE_FILES,
  type ManifestFile,
  TwocanError,
  toBase64Url,
} from "@twocan/protocol";
import {
  chunkCount,
  chunkLength,
  DATA_HIGH_WATER,
  negotiateVersion,
  peerErrorCode,
  SUPPORTED_VERSIONS,
  toTwocanError,
} from "./common.ts";
import { ControlChannel } from "./control-channel.ts";
import { deferred, Signal } from "./deferred.ts";
import { isFinished, TransferStore } from "./store.ts";
import { type Clock, type PeerTransport, type SendFile, systemClock } from "./types.ts";

/** What the sender is doing between chunks. Shown in the diagnostics readout. */
export type SenderWait = "idle" | "network" | "receiver" | "reading" | "encrypting";

export type SenderFlow = {
  /** File bytes handed to the data channel so far. */
  sentBytes: number;
  /** Sent but not yet written by the receiver (flow-control credit outstanding). */
  inFlight: number;
  /** Most bytes allowed in flight. */
  window: number;
  /** Bytes queued inside the browser, not yet on the network. */
  buffered: number;
  waitingOn: SenderWait;
  /** Milliseconds spent in each state since the first chunk. */
  timeIn: Record<SenderWait, number>;
};

export type SenderOptions = {
  transport: PeerTransport;
  secrets: BatchSecrets;
  files: readonly SendFile[];
  clock?: Clock;
};

/** Bytes kept free in each manifest page for the envelope and JSON overhead. */
const MANIFEST_PAGE_BUDGET = MAX_CONTROL_MESSAGE_BYTES - 4096;
const encoder = new TextEncoder();

/**
 * Sender side of one batch: hello → manifest → wait for accept → stream files in order.
 * Files are pipelined: the next file starts without waiting for the previous `file-result`.
 */
export class SenderSession {
  readonly store: TransferStore;
  private readonly control: ControlChannel;
  private readonly sealer: DataSealer;
  private readonly batchId = toBase64Url(randomBytes(BATCH_ID_BYTES));
  private readonly wake = new Signal();
  private readonly results = new Map<number, ControlMessage & { t: "file-result" }>();
  private readonly helloReceived = deferred<number[]>();
  private readonly decision = deferred<"all" | number[] | null>();
  private readonly acked = new Map<number, number>();
  /** Hashes of files that are sent but not reported saved yet. */
  private readonly sentHashes = new Map<number, string>();
  /** Flow control: bytes sent, and bytes the receiver has returned as credit. */
  private sentTotal = 0;
  private credited = 0;
  private selected: number[] = [];
  private selectedSet = new Set<number>();
  private started = false;
  /** How the receiver saves files, from its `hello`. */
  peerSink: "file" | "directory" | "opfs" | "memory" | undefined;

  private readonly clock: Clock;
  private wait: SenderWait = "idle";
  private waitSince = 0;
  private readonly timeIn: Record<SenderWait, number> = {
    idle: 0,
    network: 0,
    receiver: 0,
    reading: 0,
    encrypting: 0,
  };

  constructor(private readonly options: SenderOptions) {
    this.clock = options.clock ?? systemClock;
    this.store = new TransferStore(this.clock);
    const cipher = new MessageCipher(options.secrets.ctrl.s2r, options.secrets.ctrl.r2s, "ctrl");
    this.control = new ControlChannel(cipher, (m) => options.transport.sendControl(m));
    this.sealer = new DataSealer(options.secrets.data.s2r);
    this.store.setTotals(
      options.files.length,
      options.files.reduce((n, f) => n + f.size, 0),
    );
  }

  /** Runs the whole batch. Resolves when finished, whatever the outcome; see `store.phase`. */
  async run(): Promise<void> {
    if (this.started) throw new Error("SenderSession.run called twice");
    this.started = true;
    this.options.transport.connect({
      onControl: (m) => {
        this.control
          .receive(m, (msg) => this.onControl(msg))
          .catch((e) => this.fail(toTwocanError(e)));
      },
      // The receiver never sends data frames.
      onData: () => this.fail(new TwocanError("E_INTEGRITY", "unexpected data frame")),
      onDataDrain: () => this.wake.notify(),
      onClose: () => this.fail(new TwocanError("E_PEER_LEFT")),
    });

    try {
      await this.control.send({
        t: "hello",
        versions: [...SUPPORTED_VERSIONS],
        caps: { folders: true, maxChunk: CHUNK_SIZE },
      });
      negotiateVersion(await this.helloReceived.promise);
      await this.sendManifest();
      this.store.setPhase({ kind: "offered" });

      const choice = await this.decision.promise;
      if (choice === null) {
        this.store.setPhase({ kind: "declined" });
        return;
      }
      this.selected = this.resolveSelection(choice);
      this.selectedSet = new Set(this.selected);
      this.store.setSelection(choice, (i) => this.options.files[i]?.size ?? 0);
      this.store.setPhase({ kind: "transferring" });

      for (const idx of this.selected) {
        if (isFinished(this.store.phase)) return;
        await this.sendFile(idx);
      }
      await this.waitFor(() => this.results.size === this.selected.length);
      if (isFinished(this.store.phase)) return;
      await this.control.send({ t: "bye" });
      let failedFiles = 0;
      for (const r of this.results.values()) if (!r.ok) failedFiles++;
      this.store.setPhase({ kind: "completed", failedFiles });
    } catch (error) {
      this.fail(toTwocanError(error));
    }
  }

  /** Ends the session with `code` and tells the receiver, e.g. `E_RELAY_TOO_LARGE`. */
  abort(code: ErrorCode): void {
    this.fail(new TwocanError(code));
  }

  /** Cancels the whole batch and tells the receiver. */
  cancel(): void {
    if (isFinished(this.store.phase)) return;
    this.control.send({ t: "cancel", scope: "batch" }).catch(() => {});
    this.store.setPhase({ kind: "cancelled", by: "local" });
    this.stopWaiting();
  }

  private onControl(msg: ControlMessage): void {
    switch (msg.t) {
      case "hello":
        this.peerSink = msg.caps.sink;
        this.helloReceived.resolve(msg.versions);
        return;
      case "accept":
        if (msg.batchId !== this.batchId)
          throw new TwocanError("E_INTEGRITY", "accept for another batch");
        this.decision.resolve(msg.files);
        return;
      case "decline":
        if (msg.batchId !== this.batchId)
          throw new TwocanError("E_INTEGRITY", "decline for another batch");
        this.decision.resolve(null);
        return;
      case "ack":
        this.onAck(msg.idx, msg.written);
        return;
      case "credit":
        this.credited += msg.bytes;
        if (this.credited > this.sentTotal)
          throw new TwocanError("E_INTEGRITY", "credit beyond sent bytes");
        this.wake.notify();
        return;
      case "file-result":
        if (!this.selectedSet.has(msg.idx) || this.results.has(msg.idx)) {
          throw new TwocanError("E_INTEGRITY", "unexpected file result");
        }
        this.results.set(msg.idx, msg);
        if (!msg.ok && this.store.fileState(msg.idx).kind !== "failed") {
          this.store.setFile(msg.idx, { kind: "failed", code: msg.code ?? "E_INTERNAL" });
        }
        if (msg.ok) {
          const blake3 = this.sentHashes.get(msg.idx);
          if (blake3 === undefined)
            throw new TwocanError("E_INTEGRITY", "result for a file still being sent");
          this.sentHashes.delete(msg.idx);
          this.store.setFile(msg.idx, { kind: "done", blake3 });
        }
        this.wake.notify();
        return;
      case "cancel":
        if (msg.scope === "batch") {
          this.store.setPhase({ kind: "cancelled", by: "peer" });
          this.stopWaiting();
        }
        return;
      case "error":
        this.fail(new TwocanError(peerErrorCode(msg.code)), false);
        return;
      case "bye":
        return;
      case "manifest":
      case "file-start":
      case "file-end":
      case "pause":
      case "resume":
      case "resume-from":
        throw new TwocanError("E_INTEGRITY", `unexpected ${msg.t} from receiver`);
    }
  }

  private onAck(idx: number, written: number): void {
    const file = this.options.files[idx];
    const before = this.acked.get(idx) ?? 0;
    if (!file || !this.selectedSet.has(idx) || written < before || written > file.size)
      throw new TwocanError("E_INTEGRITY", "bad ack");
    this.acked.set(idx, written);
    if (written > before) this.store.addBytes(idx, written - before);
    if (this.sentHashes.has(idx)) this.showSaving(idx);
  }

  private async sendManifest(): Promise<void> {
    const pages: ManifestFile[][] = [[]];
    let pageBytes = 0;
    for (const [idx, f] of this.options.files.entries()) {
      const entry: ManifestFile = {
        idx,
        path: f.path,
        size: f.size,
        mime: f.mime,
        lastModified: f.lastModified,
      };
      const bytes = encoder.encode(JSON.stringify(entry)).length + 1;
      let page = pages.at(-1) as ManifestFile[];
      if (page.length >= MAX_MANIFEST_PAGE_FILES || pageBytes + bytes > MANIFEST_PAGE_BUDGET) {
        page = [];
        pages.push(page);
        pageBytes = 0;
      }
      page.push(entry);
      pageBytes += bytes;
    }
    const { totalFiles, totalBytes } = this.store.getSnapshot();
    for (const [part, files] of pages.entries()) {
      await this.control.send({
        t: "manifest",
        batchId: this.batchId,
        part,
        parts: pages.length,
        totalFiles,
        totalBytes,
        files,
      });
    }
  }

  private resolveSelection(choice: "all" | number[]): number[] {
    if (choice === "all") return this.options.files.map((_, i) => i);
    const unique = [...new Set(choice)].sort((a, b) => a - b);
    if (unique.length !== choice.length || unique.some((i) => i >= this.options.files.length)) {
      throw new TwocanError("E_INTEGRITY", "invalid selection");
    }
    return unique;
  }

  private async sendFile(idx: number): Promise<void> {
    const file = this.options.files[idx] as SendFile;
    const attempt = 0;
    const hasher = createFileHasher();
    this.store.setFile(idx, { kind: "active", bytes: 0 });

    const chunks = chunkCount(file.size);
    for (let chunk = 0; chunk < chunks; chunk++) {
      const length = chunkLength(file.size, chunk);
      // Wait for room: credit from the receiver, and space in the browser's send queue.
      while (!isFinished(this.store.phase) && !this.results.has(idx)) {
        const credit = this.sentTotal - this.credited + length <= CREDIT_WINDOW_BYTES;
        const { dataBufferedAmount, dataHighWater = DATA_HIGH_WATER } = this.options.transport;
        if (credit && dataBufferedAmount < dataHighWater) break;
        this.enter(credit ? "network" : "receiver");
        await this.wake.wait();
      }
      // The receiver gave up on this file (for example, disk full): move on.
      if (isFinished(this.store.phase) || this.results.has(idx)) {
        this.enter("idle");
        return;
      }
      let data: Uint8Array;
      this.enter("reading");
      try {
        data = await file.source.read(chunk * CHUNK_SIZE, length);
        if (data.length !== length) throw new Error("short read");
      } catch {
        this.enter("idle");
        await this.abandonFile(idx, "E_SOURCE_CHANGED");
        return;
      }
      hasher.update(data);
      this.enter("encrypting");
      const frame = await this.sealer.seal({ fileIdx: idx, attempt, chunk }, data);
      this.enter("idle");
      if (isFinished(this.store.phase)) return;
      this.options.transport.sendData(frame);
      this.sentTotal += length;
    }
    const blake3 = hasher.digestHex();
    // Before the message goes out: the result can be back before `send` returns.
    this.sentHashes.set(idx, blake3);
    this.showSaving(idx);
    await this.control.send({ t: "file-end", idx, size: file.size, blake3 });
  }

  /** The receiver has every byte of a file and is now checking and saving it. */
  private showSaving(idx: number): void {
    if (this.results.has(idx)) return;
    if ((this.acked.get(idx) ?? 0) === this.options.files[idx]?.size)
      this.store.setFile(idx, { kind: "saving" });
  }

  /** Stops one file whose source failed, and tells the receiver to discard it. */
  private async abandonFile(idx: number, code: ErrorCode): Promise<void> {
    this.store.setFile(idx, { kind: "failed", code });
    await this.control.send({ t: "cancel", scope: "file", idx, code });
    // Do not start the next file until the receiver has dropped this one, so files never overlap.
    await this.waitFor(() => this.results.has(idx));
  }

  /** Flow-control and timing numbers for the diagnostics readout. Cheap; safe to poll. */
  flow(): SenderFlow {
    const timeIn = { ...this.timeIn };
    if (this.waitSince > 0 && !isFinished(this.store.phase))
      timeIn[this.wait] += this.clock.now() - this.waitSince;
    return {
      sentBytes: this.sentTotal,
      inFlight: this.sentTotal - this.credited,
      window: CREDIT_WINDOW_BYTES,
      buffered: this.options.transport.dataBufferedAmount,
      waitingOn: this.wait,
      timeIn,
    };
  }

  private enter(state: SenderWait): void {
    const now = this.clock.now();
    if (this.waitSince > 0) this.timeIn[this.wait] += now - this.waitSince;
    this.wait = state;
    this.waitSince = now;
  }

  /** Waits, without timers, until `ready()` holds or the session finishes. */
  private async waitFor(ready: () => boolean): Promise<void> {
    while (!ready() && !isFinished(this.store.phase)) await this.wake.wait();
  }

  private stopWaiting(): void {
    this.decision.resolve(null);
    this.helloReceived.reject(new TwocanError(this.failureCode()));
    this.wake.notify();
  }

  private failureCode(): ErrorCode {
    const p = this.store.phase;
    return p.kind === "failed" ? p.code : "E_CANCELLED";
  }

  private fail(error: TwocanError, tellPeer = true): void {
    if (isFinished(this.store.phase)) return;
    if (tellPeer && error.code !== "E_PEER_LEFT")
      this.control.send({ t: "error", code: error.code }).catch(() => {});
    this.store.setPhase({ kind: "failed", code: error.code });
    this.stopWaiting();
  }
}
