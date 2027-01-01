import { randomBytes } from "@twocan/crypto";
import type { FileSink, IncomingFile, SinkFactory } from "@twocan/engine";
import { toBase64Url } from "@twocan/protocol";
import { trustedScriptUrl } from "@/lib/trusted-types";
import { STAGING_DIR, type StagingRequest, type StagingResponse } from "./staging-protocol.ts";
import workerUrl from "./staging-worker.ts?worker&url";
import { type ZipEntry, zip } from "./zip.ts";

/**
 * Receiving in browsers without the save dialog (Firefox, Safari, Brave by default, phones):
 * files are written to the browser's private storage while they arrive, then handed to the user
 * as normal downloads. Each receiving tab owns one session folder, guarded by a Web Lock, so a
 * later visit can delete folders that no open tab still uses.
 */

type Dir = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};

const LOCK_PREFIX = "twocan-staging:";
/** Room kept free beyond the files themselves. */
const SPACE_MARGIN = 16 * 1024 * 1024;

async function stagingRoot(): Promise<Dir> {
  const root = await navigator.storage.getDirectory();
  return (await root.getDirectoryHandle(STAGING_DIR, { create: true })) as Dir;
}

/** Deletes session folders whose tab is gone (no Web Lock held). Best effort. */
export async function sweepStaging(): Promise<void> {
  if (!navigator.locks) return;
  try {
    const held = new Set((await navigator.locks.query()).held?.map((l) => l.name));
    const root = await stagingRoot();
    for await (const [name] of root.entries()) {
      if (!held.has(LOCK_PREFIX + name))
        await root.removeEntry(name, { recursive: true }).catch(() => {});
    }
  } catch {
    // Storage unavailable: nothing to sweep.
  }
}

/** Bytes this site may still store, or `null` if the browser does not say. */
export async function storageRoom(): Promise<number | null> {
  try {
    const est = await navigator.storage.estimate();
    if (!est.quota) return null;
    return Math.max(0, est.quota - (est.usage ?? 0));
  } catch {
    return null;
  }
}

/**
 * Makes sure `bytes` fit. Clears abandoned staging first; if that is not enough, asks for
 * persistent storage, which lifts Firefox's per-site cap (Firefox shows a prompt). Call from a
 * user gesture.
 */
export async function ensureSpace(bytes: number): Promise<boolean> {
  const need = bytes + SPACE_MARGIN;
  let room = await storageRoom();
  if (room === null || room >= need) return true;
  await sweepStaging();
  room = await storageRoom();
  if (room === null || room >= need) return true;
  const granted = await navigator.storage.persist?.().catch(() => false);
  if (granted) room = await storageRoom();
  return room === null || room >= need;
}

class StagingWorker {
  private readonly worker: Worker;
  private readonly pending = new Map<number, (r: StagingResponse) => void>();
  private nextId = 1;

  constructor() {
    this.worker = new Worker(trustedScriptUrl(workerUrl), {
      type: "module",
      name: "twocan-staging",
    });
    this.worker.onmessage = (e: MessageEvent<StagingResponse>) => {
      const done = this.pending.get(e.data.id);
      this.pending.delete(e.data.id);
      done?.(e.data);
    };
  }

  async call(
    req: DistributiveOmit<StagingRequest, "id">,
    transfer: Transferable[] = [],
  ): Promise<number | undefined> {
    const id = this.nextId++;
    const res = await new Promise<StagingResponse>((resolve) => {
      this.pending.set(id, resolve);
      this.worker.postMessage({ ...req, id }, transfer);
    });
    // Recreate the error with its name, so a full disk maps to `E_DISK_FULL`.
    if (!res.ok) throw new DOMException(res.message, res.name);
    return res.value;
  }

  terminate(): void {
    this.worker.terminate();
    for (const resolve of this.pending.values())
      resolve({ id: 0, ok: false, name: "AbortError", message: "stopped" });
    this.pending.clear();
  }
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

const fileName = (idx: number) => `f${idx}`;

export class StagingArea {
  private readonly worker = new StagingWorker();
  private releaseLock?: () => void;
  private readonly crcs = new Map<number, number>();

  private constructor(readonly session: string) {}

  /**
   * Clears abandoned sessions, then opens a fresh one held by this tab. Throws when the browser
   * gives this page no file storage, as some private windows do.
   */
  static async open(): Promise<StagingArea> {
    await sweepStaging();
    await stagingRoot();
    const area = new StagingArea(toBase64Url(randomBytes(12)));
    if (navigator.locks) {
      await new Promise<void>((acquired) => {
        void navigator.locks.request(LOCK_PREFIX + area.session, () => {
          acquired();
          return new Promise<void>((release) => {
            area.releaseLock = release;
          });
        });
      });
    }
    return area;
  }

  sinks(): SinkFactory {
    const worker = this.worker;
    const { session, crcs } = this;
    return {
      async open(file: IncomingFile): Promise<FileSink> {
        const handle = (await worker.call({
          op: "open",
          session,
          name: fileName(file.idx),
        })) as number;
        let done = false;
        return {
          async write(chunk) {
            // Copy, so the engine's buffer stays intact, and move the copy to the worker.
            const copy = chunk.slice().buffer;
            await worker.call({ op: "write", handle, data: copy }, [copy]);
          },
          async commit() {
            done = true;
            crcs.set(file.idx, (await worker.call({ op: "close", handle })) ?? 0);
          },
          async abort() {
            if (done) return;
            done = true;
            await worker.call({ op: "abort", handle }).catch(() => {});
          },
        };
      },
    };
  }

  /** The finished file, backed by disk. */
  async file(idx: number): Promise<File> {
    const root = await stagingRoot();
    const dir = await root.getDirectoryHandle(this.session);
    return (await dir.getFileHandle(fileName(idx))).getFile();
  }

  /** Finished files as one ZIP that keeps their folders. */
  async zip(files: readonly IncomingFile[]): Promise<Blob> {
    const entries: ZipEntry[] = [];
    for (const f of files) {
      entries.push({
        path: f.segments.join("/"),
        file: await this.file(f.idx),
        crc32: this.crcs.get(f.idx) ?? 0,
        lastModified: f.lastModified,
      });
    }
    return zip(entries);
  }

  /**
   * Stops writing and lets a later visit delete this session. Files are not deleted now: a
   * download the user started may still be reading them.
   */
  release(): void {
    this.worker.terminate();
    this.releaseLock?.();
    this.releaseLock = undefined;
  }
}

/** Name for the download: the file name, with folders joined in when there are any. */
export function downloadName(segments: readonly string[]): string {
  return segments.join(" - ");
}

/** Hands a file to the browser's download flow. Call from a user gesture. */
export function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  // The URL is freed when the page closes. Revoking early can cut off a long download.
}
