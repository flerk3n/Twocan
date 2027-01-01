import type { ErrorCode } from "@twocan/protocol";
import type { Clock } from "./types.ts";

export type Phase =
  /** Exchanging `hello` and, for the receiver, collecting the manifest. */
  | { kind: "connecting" }
  /** Sender: waiting for the receiver's decision. Receiver: offer ready for the user. */
  | { kind: "offered" }
  | { kind: "transferring" }
  | { kind: "completed"; failedFiles: number }
  | { kind: "declined" }
  | { kind: "cancelled"; by: "local" | "peer" }
  | { kind: "failed"; code: ErrorCode };

export type FileState =
  | { kind: "pending" }
  | { kind: "skipped" }
  | { kind: "active"; bytes: number }
  /** All bytes are there; the receiver checks the hash and its browser puts the file in place. */
  | { kind: "saving" }
  | { kind: "done"; blake3: string }
  | { kind: "failed"; code: ErrorCode };

/**
 * Small on purpose: batches may hold a million files, so per-file state is read through
 * `fileState(idx)` and `filesVersion` changes whenever any file's state changes.
 */
export type TransferSnapshot = {
  phase: Phase;
  totalFiles: number;
  totalBytes: number;
  /** Bytes of accepted files. */
  selectedBytes: number;
  doneBytes: number;
  filesDone: number;
  filesFailed: number;
  currentFile: number | null;
  /** The file being checked and saved. This can take a while for a big one. */
  savingFile: number | null;
  /** Bytes per second, smoothed. 0 until measured. */
  speed: number;
  /** Milliseconds left at the current speed, or null when unknown. */
  etaMs: number | null;
  filesVersion: number;
};

export const isFinished = (phase: Phase): boolean =>
  phase.kind === "completed" ||
  phase.kind === "declined" ||
  phase.kind === "cancelled" ||
  phase.kind === "failed";

const SPEED_WINDOW_MS = 500;
const SPEED_SMOOTHING = 0.3;
const EMIT_INTERVAL_MS = 100;

/**
 * Snapshot store for `useSyncExternalStore`. Phase and file changes publish at once;
 * byte progress is coalesced to one publish per 100 ms, checked on each progress event
 * rather than on a timer.
 */
export class TransferStore {
  private snapshot: TransferSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly files: FileState[] = [];
  private lastEmit = Number.NEGATIVE_INFINITY;
  private sample = { at: 0, bytes: 0 };

  constructor(private readonly clock: Clock) {
    this.snapshot = {
      phase: { kind: "connecting" },
      totalFiles: 0,
      totalBytes: 0,
      selectedBytes: 0,
      doneBytes: 0,
      filesDone: 0,
      filesFailed: 0,
      currentFile: null,
      savingFile: null,
      speed: 0,
      etaMs: null,
      filesVersion: 0,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): TransferSnapshot => this.snapshot;

  fileState(idx: number): FileState {
    return this.files[idx] ?? { kind: "pending" };
  }

  get phase(): Phase {
    return this.snapshot.phase;
  }

  setPhase(phase: Phase): void {
    if (isFinished(this.snapshot.phase)) return;
    if (phase.kind === "transferring")
      this.sample = { at: this.clock.now(), bytes: this.snapshot.doneBytes };
    this.publish({
      ...this.snapshot,
      phase,
      ...(isFinished(phase) ? { speed: 0, etaMs: null, savingFile: null } : {}),
    });
  }

  setTotals(totalFiles: number, totalBytes: number): void {
    this.files.length = totalFiles;
    this.files.fill({ kind: "pending" });
    this.publish({ ...this.snapshot, totalFiles, totalBytes, selectedBytes: totalBytes });
  }

  setSelection(selectedIdx: readonly number[] | "all", sizeOf: (idx: number) => number): void {
    if (selectedIdx === "all") return;
    const chosen = new Set(selectedIdx);
    let selectedBytes = 0;
    for (let i = 0; i < this.files.length; i++) {
      if (chosen.has(i)) selectedBytes += sizeOf(i);
      else this.files[i] = { kind: "skipped" };
    }
    this.publish({ ...this.snapshot, selectedBytes, filesVersion: this.snapshot.filesVersion + 1 });
  }

  setFile(idx: number, state: FileState): void {
    const before = this.files[idx];
    this.files[idx] = state;
    const s = this.snapshot;
    const count = (st: FileState | undefined, kind: FileState["kind"]) =>
      st?.kind === kind ? 1 : 0;
    const done = count(state, "done") - count(before, "done");
    const failed = count(state, "failed") - count(before, "failed");
    this.publish({
      ...s,
      filesDone: s.filesDone + done,
      filesFailed: s.filesFailed + failed,
      currentFile: state.kind === "active" ? idx : s.currentFile === idx ? null : s.currentFile,
      savingFile: state.kind === "saving" ? idx : s.savingFile === idx ? null : s.savingFile,
      filesVersion: s.filesVersion + 1,
    });
  }

  /** Adds transferred bytes and updates the active file's count. */
  addBytes(idx: number, bytes: number): void {
    const f = this.files[idx];
    if (f?.kind === "active") f.bytes += bytes;
    const now = this.clock.now();
    const s = this.snapshot;
    const doneBytes = s.doneBytes + bytes;
    let speed = s.speed;
    const elapsed = now - this.sample.at;
    if (elapsed >= SPEED_WINDOW_MS) {
      const instant = ((doneBytes - this.sample.bytes) * 1000) / elapsed;
      speed = speed === 0 ? instant : speed + SPEED_SMOOTHING * (instant - speed);
      this.sample = { at: now, bytes: doneBytes };
    }
    const remaining = Math.max(0, s.selectedBytes - doneBytes);
    const etaMs = speed > 0 ? (remaining / speed) * 1000 : null;
    const next = { ...s, doneBytes, speed, etaMs };
    if (now - this.lastEmit >= EMIT_INTERVAL_MS || remaining === 0) this.publish(next);
    else this.snapshot = next;
  }

  private publish(next: TransferSnapshot): void {
    this.snapshot = next;
    this.lastEmit = this.clock.now();
    for (const l of this.listeners) l();
  }
}
