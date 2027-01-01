import {
  type BatchSecrets,
  createFileHasher,
  DataOpener,
  type FileHasher,
  MessageCipher,
} from "@twocan/crypto";
import {
  AEAD_TAG_SIZE,
  CHUNK_SIZE,
  type ControlMessage,
  decodeFrame,
  type ErrorCode,
  FRAME_HEADER_SIZE,
  type ManifestFile,
  TwocanError,
} from "@twocan/protocol";
import {
  CREDIT_BATCH_BYTES,
  chunkCount,
  chunkLength,
  negotiateVersion,
  peerErrorCode,
  SUPPORTED_VERSIONS,
  toTwocanError,
  writeErrorCode,
} from "./common.ts";
import { ControlChannel } from "./control-channel.ts";
import { deferred } from "./deferred.ts";
import { PathPlanner } from "./paths.ts";
import { isFinished, TransferStore } from "./store.ts";
import {
  type Clock,
  type FileSink,
  type IncomingFile,
  type PeerTransport,
  type SinkFactory,
  systemClock,
} from "./types.ts";

export type ReceiverOptions = {
  transport: PeerTransport;
  secrets: BatchSecrets;
  clock?: Clock;
  sinkKind?: "file" | "directory" | "opfs" | "memory";
};

export type ReceiverFlow = {
  /** Data frames that arrived but are not processed yet. Growing means this side is the bottleneck. */
  queued: number;
  /** File bytes decrypted and written. */
  writtenBytes: number;
  chunks: number;
  /** Total milliseconds spent decrypting and writing chunks. */
  decryptMs: number;
  writeMs: number;
};

export type Offer = {
  totalFiles: number;
  totalBytes: number;
  files: readonly IncomingFile[];
};

type OpenFile = {
  idx: number;
  size: number;
  nextChunk: number;
  written: number;
  /** Last `written` value reported to the sender. */
  acked: number;
  hasher: FileHasher;
  sink: FileSink;
};

/**
 * Receiver side of one batch.
 *
 * The data channel and the control channel are not ordered relative to each other, so the data
 * stream describes itself: each frame carries its file index and chunk number. A file opens when
 * its first chunk arrives and finishes when both its last chunk and its `file-end` (with the
 * BLAKE3 hash) are in, in either order. Empty files are one empty chunk.
 */
export class ReceiverSession {
  readonly store: TransferStore;
  private readonly control: ControlChannel;
  private readonly opener: DataOpener;
  private readonly offerReady = deferred<Offer>();
  private readonly finished = deferred<void>();
  private readonly manifest: ManifestFile[] = [];
  private incoming: IncomingFile[] = [];
  private batchId?: string;
  private manifestParts = 0;
  private partsSeen = 0;
  private sinks?: SinkFactory;
  private selected = new Set<number>();
  /** Files that are done or failed. */
  private readonly resolved = new Set<number>();
  /** The file whose chunks are arriving. Files arrive one after another, in index order. */
  private current?: OpenFile;
  /** Fully written files waiting for their `file-end`. */
  private readonly awaitingEnd = new Map<number, OpenFile>();
  /** `file-end` hashes that arrived before the file's last chunk. */
  private readonly ends = new Map<number, string>();
  private lastStarted = -1;
  private pendingCredit = 0;
  private byeReceived = false;
  /** Data frames and file-boundary events are processed strictly one at a time. */
  private queue: Promise<void> = Promise.resolve();
  private started = false;

  private readonly clock: Clock;
  private readonly stats = { queued: 0, writtenBytes: 0, chunks: 0, decryptMs: 0, writeMs: 0 };

  constructor(private readonly options: ReceiverOptions) {
    this.clock = options.clock ?? systemClock;
    this.store = new TransferStore(this.clock);
    const cipher = new MessageCipher(options.secrets.ctrl.r2s, options.secrets.ctrl.s2r, "ctrl");
    this.control = new ControlChannel(cipher, (m) => options.transport.sendControl(m));
    this.opener = new DataOpener(options.secrets.data.s2r);
  }

  /** Connects and resolves with the offer once the full manifest has arrived. */
  start(): Promise<Offer> {
    if (this.started) throw new Error("ReceiverSession.start called twice");
    this.started = true;
    this.options.transport.connect({
      onControl: (m) => {
        this.control
          .receive(m, (msg) => this.onControl(msg))
          .catch((e) => this.fail(toTwocanError(e)));
      },
      onData: (frame) => {
        this.stats.queued++;
        this.enqueue(async () => {
          try {
            await this.onFrame(frame);
          } finally {
            this.stats.queued--;
          }
        });
      },
      onDataDrain: () => {},
      onClose: () => this.fail(new TwocanError("E_PEER_LEFT")),
    });
    this.control
      .send({
        t: "hello",
        versions: [...SUPPORTED_VERSIONS],
        caps: { folders: true, sink: this.options.sinkKind ?? "memory", maxChunk: CHUNK_SIZE },
      })
      .catch((e) => this.fail(toTwocanError(e)));
    return this.offerReady.promise;
  }

  /** Accepts all files, or a subset, and starts writing through `sinks`. */
  async accept(sinks: SinkFactory, files: "all" | readonly number[] = "all"): Promise<void> {
    if (this.store.phase.kind !== "offered" || !this.batchId) throw new Error("no offer to accept");
    const chosen =
      files === "all" ? this.incoming.map((f) => f.idx) : [...new Set(files)].sort((a, b) => a - b);
    if (chosen.some((i) => i < 0 || i >= this.incoming.length))
      throw new RangeError("unknown file index");
    this.sinks = sinks;
    this.selected = new Set(chosen);
    if (files !== "all") this.store.setSelection(chosen, (i) => this.incoming[i]?.size ?? 0);
    this.store.setPhase({ kind: "transferring" });
    await this.control.send({
      t: "accept",
      batchId: this.batchId,
      files: files === "all" ? "all" : chosen,
    });
  }

  async decline(): Promise<void> {
    if (this.store.phase.kind !== "offered" || !this.batchId) return;
    await this.control.send({ t: "decline", batchId: this.batchId }).catch(() => {});
    this.store.setPhase({ kind: "declined" });
    this.finished.resolve();
  }

  /** Ends the session with `code` and tells the sender, e.g. `E_RELAY_TOO_LARGE`. */
  abort(code: ErrorCode): void {
    this.fail(new TwocanError(code));
  }

  cancel(): void {
    if (isFinished(this.store.phase)) return;
    this.control.send({ t: "cancel", scope: "batch" }).catch(() => {});
    this.store.setPhase({ kind: "cancelled", by: "local" });
    this.enqueue(() => this.abortAll());
    this.finished.resolve();
  }

  /**
   * Resolves when the batch ends, whatever the outcome (see `store.phase`), and only after any
   * partial file has been aborted, so callers never see "finished" with a partial file on disk.
   */
  done(): Promise<void> {
    return this.finished.promise.then(() => this.queue);
  }

  private enqueue(fn: () => Promise<void> | void): void {
    this.queue = this.queue.then(fn).catch((e) => this.fail(toTwocanError(e)));
  }

  private onControl(msg: ControlMessage): void {
    switch (msg.t) {
      case "hello":
        negotiateVersion(msg.versions);
        return;
      case "manifest":
        this.onManifest(msg);
        return;
      case "file-end":
        this.enqueue(() => this.onFileEnd(msg.idx, msg.size, msg.blake3));
        return;
      case "cancel":
        if (msg.scope === "batch") {
          this.store.setPhase({ kind: "cancelled", by: "peer" });
          this.enqueue(() => this.abortAll());
          this.finished.resolve();
        } else if (msg.idx !== undefined) {
          const idx = msg.idx;
          if (!this.selected.has(idx))
            throw new TwocanError("E_INTEGRITY", "cancel for a file not accepted");
          this.enqueue(() => this.failFile(idx, msg.code ?? "E_CANCELLED"));
        }
        return;
      case "error":
        this.fail(new TwocanError(peerErrorCode(msg.code)), false);
        return;
      case "bye":
        this.enqueue(() => {
          this.byeReceived = true;
          this.maybeComplete();
        });
        return;
      case "file-start":
      case "accept":
      case "decline":
      case "credit":
      case "ack":
      case "file-result":
      case "pause":
      case "resume":
      case "resume-from":
        throw new TwocanError("E_INTEGRITY", `unexpected ${msg.t} from sender`);
    }
  }

  private onManifest(msg: ControlMessage & { t: "manifest" }): void {
    if (this.store.phase.kind !== "connecting")
      throw new TwocanError("E_INTEGRITY", "manifest after offer");
    if (this.batchId === undefined) {
      // Every page but an empty batch's single page holds at least one file.
      if (msg.parts > Math.max(1, msg.totalFiles))
        throw new TwocanError("E_INTEGRITY", "too many manifest pages");
      this.batchId = msg.batchId;
      this.manifestParts = msg.parts;
      this.store.setTotals(msg.totalFiles, msg.totalBytes);
    }
    const s = this.store.getSnapshot();
    if (
      msg.batchId !== this.batchId ||
      msg.parts !== this.manifestParts ||
      msg.part !== this.partsSeen ||
      msg.totalFiles !== s.totalFiles ||
      msg.totalBytes !== s.totalBytes
    ) {
      throw new TwocanError("E_INTEGRITY", "inconsistent manifest");
    }
    this.partsSeen++;
    for (const f of msg.files) {
      if (f.idx !== this.manifest.length || this.manifest.length >= s.totalFiles) {
        throw new TwocanError("E_INTEGRITY", "manifest out of order");
      }
      this.manifest.push(f);
    }
    if (this.partsSeen < this.manifestParts) return;

    const bytes = this.manifest.reduce((n, f) => n + f.size, 0);
    if (this.manifest.length !== s.totalFiles || bytes !== s.totalBytes) {
      throw new TwocanError("E_INTEGRITY", "manifest totals mismatch");
    }
    const planner = new PathPlanner();
    this.incoming = this.manifest.map((f) => ({
      idx: f.idx,
      segments: planner.plan(f.path),
      size: f.size,
      mime: f.mime,
      lastModified: f.lastModified,
    }));
    this.store.setPhase({ kind: "offered" });
    this.offerReady.resolve({
      totalFiles: s.totalFiles,
      totalBytes: s.totalBytes,
      files: this.incoming,
    });
  }

  private async onFrame(frame: Uint8Array): Promise<void> {
    if (isFinished(this.store.phase)) return;
    let fileIdx: number;
    try {
      fileIdx = decodeFrame(frame).fileIdx;
    } catch (cause) {
      throw new TwocanError("E_INTEGRITY", "malformed data frame", { cause });
    }
    const plainLength = frame.byteLength - FRAME_HEADER_SIZE - AEAD_TAG_SIZE;

    // Frames still in flight for a file that already failed: drop them, but return the credit.
    if (this.resolved.has(fileIdx)) {
      this.giveCredit(plainLength);
      return;
    }
    if (!this.current || this.current.idx !== fileIdx) await this.openFile(fileIdx);
    const f = this.current;
    if (!f) {
      this.giveCredit(plainLength);
      return;
    }

    if (f.nextChunk >= chunkCount(f.size)) throw new TwocanError("E_INTEGRITY", "too many chunks");
    let data: Uint8Array;
    const opened = this.clock.now();
    try {
      data = await this.opener.open(frame, { fileIdx, attempt: 0, chunk: f.nextChunk });
      this.stats.decryptMs += this.clock.now() - opened;
    } catch (cause) {
      throw new TwocanError("E_INTEGRITY", "data frame failed authentication", { cause });
    }
    if (data.length !== chunkLength(f.size, f.nextChunk))
      throw new TwocanError("E_INTEGRITY", "bad chunk length");
    f.nextChunk++;
    f.hasher.update(data);
    const writing = this.clock.now();
    try {
      if (data.length > 0) await f.sink.write(data);
      this.stats.writeMs += this.clock.now() - writing;
      this.stats.chunks++;
      this.stats.writtenBytes += data.length;
    } catch (error) {
      this.giveCredit(data.length);
      await this.failFile(fileIdx, writeErrorCode(error));
      return;
    }
    f.written += data.length;
    this.store.addBytes(fileIdx, data.length);
    this.giveCredit(data.length);

    if (f.nextChunk === chunkCount(f.size)) {
      this.current = undefined;
      this.awaitingEnd.set(fileIdx, f);
      const hash = this.ends.get(fileIdx);
      if (hash !== undefined) await this.finishFile(f, hash);
    }
  }

  /** Opens the sink for a file whose first chunk just arrived. */
  private async openFile(idx: number): Promise<void> {
    if (this.store.phase.kind !== "transferring" || !this.sinks) {
      throw new TwocanError("E_INTEGRITY", "data before accept");
    }
    // Chunks of a file arrive contiguously, files in increasing index order.
    if (this.current || !this.selected.has(idx) || idx <= this.lastStarted) {
      throw new TwocanError("E_INTEGRITY", "unexpected data frame");
    }
    this.lastStarted = idx;
    const file = this.incoming[idx] as IncomingFile;
    let sink: FileSink;
    try {
      sink = await this.sinks.open(file);
    } catch (error) {
      await this.failFile(idx, writeErrorCode(error));
      return;
    }
    this.current = {
      idx,
      size: file.size,
      nextChunk: 0,
      written: 0,
      acked: 0,
      hasher: createFileHasher(),
      sink,
    };
    this.store.setFile(idx, { kind: "active", bytes: 0 });
  }

  private async onFileEnd(idx: number, size: number, blake3: string): Promise<void> {
    if (this.resolved.has(idx)) return;
    const file = this.incoming[idx];
    if (!this.selected.has(idx) || !file || size !== file.size || this.ends.has(idx)) {
      throw new TwocanError("E_INTEGRITY", "unexpected file-end");
    }
    this.ends.set(idx, blake3);
    const written = this.awaitingEnd.get(idx);
    if (written) await this.finishFile(written, blake3);
  }

  private async finishFile(f: OpenFile, expected: string): Promise<void> {
    // After cancel or failure, nothing more is committed; `abortAll` discards the file.
    if (isFinished(this.store.phase)) return;
    this.awaitingEnd.delete(f.idx);
    this.ends.delete(f.idx);
    this.flushCredit();
    // Saving a big file takes the browser a while. Both sides should show that, not a stall.
    this.store.setFile(f.idx, { kind: "saving" });
    await this.control.send({ t: "ack", idx: f.idx, written: f.written });
    const digest = f.hasher.digestHex();
    if (digest !== expected) {
      await this.failFile(f.idx, "E_INTEGRITY", f);
      return;
    }
    try {
      await f.sink.commit();
    } catch (error) {
      await this.failFile(f.idx, writeErrorCode(error), f);
      return;
    }
    this.resolved.add(f.idx);
    this.store.setFile(f.idx, { kind: "done", blake3: digest });
    await this.control.send({ t: "file-result", idx: f.idx, ok: true });
    this.maybeComplete();
  }

  /** Discards one file and reports it; the rest of the batch continues. */
  private async failFile(idx: number, code: ErrorCode, open?: OpenFile): Promise<void> {
    if (this.resolved.has(idx)) return;
    this.resolved.add(idx);
    const f = open ?? (this.current?.idx === idx ? this.current : this.awaitingEnd.get(idx));
    if (this.current?.idx === idx) this.current = undefined;
    this.awaitingEnd.delete(idx);
    this.ends.delete(idx);
    if (f) await f.sink.abort().catch(() => {});
    this.store.setFile(idx, { kind: "failed", code });
    this.flushCredit();
    await this.control.send({ t: "file-result", idx, ok: false, code });
    this.maybeComplete();
  }

  /** Processing numbers for the diagnostics readout. Cheap; safe to poll. */
  flow(): ReceiverFlow {
    return { ...this.stats };
  }

  private giveCredit(bytes: number): void {
    if (bytes <= 0) return;
    this.pendingCredit += bytes;
    if (this.pendingCredit >= CREDIT_BATCH_BYTES) this.flushCredit();
  }

  /** Returns credit, and reports progress on the file being written. */
  private flushCredit(): void {
    if (this.pendingCredit === 0) return;
    const bytes = this.pendingCredit;
    this.pendingCredit = 0;
    const f = this.current;
    if (f && f.written > f.acked) {
      f.acked = f.written;
      this.control
        .send({ t: "ack", idx: f.idx, written: f.written })
        .catch((e) => this.fail(toTwocanError(e)));
    }
    this.control.send({ t: "credit", bytes }).catch((e) => this.fail(toTwocanError(e)));
  }

  private maybeComplete(): void {
    if (!this.byeReceived || isFinished(this.store.phase)) return;
    // Only accepted files are ever resolved, so the sizes match exactly when every one is done.
    if (this.resolved.size !== this.selected.size) {
      this.fail(new TwocanError("E_INTEGRITY", "sender finished before all files arrived"));
      return;
    }
    this.store.setPhase({ kind: "completed", failedFiles: this.store.getSnapshot().filesFailed });
    this.finished.resolve();
  }

  private async abortAll(): Promise<void> {
    const open = [...(this.current ? [this.current] : []), ...this.awaitingEnd.values()];
    this.current = undefined;
    this.awaitingEnd.clear();
    await Promise.all(open.map((f) => f.sink.abort().catch(() => {})));
  }

  private fail(error: TwocanError, tellPeer = true): void {
    if (isFinished(this.store.phase)) return;
    if (tellPeer && error.code !== "E_PEER_LEFT")
      this.control.send({ t: "error", code: error.code }).catch(() => {});
    this.store.setPhase({ kind: "failed", code: error.code });
    this.offerReady.reject(error);
    // Queued behind any write in progress, so a sink is never aborted mid-write.
    this.enqueue(() => this.abortAll());
    this.finished.resolve();
  }
}
