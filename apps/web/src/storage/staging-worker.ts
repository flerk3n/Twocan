/**
 * Writes incoming files into the browser's private storage (OPFS) with synchronous access
 * handles. Those exist only in dedicated workers, and they are the only way Safari before 26 can
 * write to OPFS at all; Chrome and Firefox support them too.
 *
 * Messages are `{ id, op, ... }`; every request gets `{ id, ok, ... }` back.
 */
import { crc32 } from "./crc32.ts";
import { STAGING_DIR, type StagingRequest, type StagingResponse } from "./staging-protocol.ts";

type SyncHandle = {
  write(buffer: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
};
type Dir = {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<Dir>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<{ createSyncAccessHandle(): Promise<SyncHandle> }>;
  removeEntry(name: string): Promise<void>;
};

type Open = { sync: SyncHandle; at: number; crc: number; dir: Dir; name: string };
const open = new Map<number, Open>();
let nextHandle = 1;

async function handle(req: StagingRequest): Promise<number | undefined> {
  switch (req.op) {
    case "open": {
      const root = (await navigator.storage.getDirectory()) as unknown as Dir;
      const staging = await root.getDirectoryHandle(STAGING_DIR, { create: true });
      const dir = await staging.getDirectoryHandle(req.session, { create: true });
      const file = await dir.getFileHandle(req.name, { create: true });
      const sync = await file.createSyncAccessHandle();
      sync.truncate(0);
      const id = nextHandle++;
      open.set(id, { sync, at: 0, crc: 0, dir, name: req.name });
      return id;
    }
    case "write": {
      const f = open.get(req.handle);
      if (!f) throw new Error("unknown handle");
      const bytes = new Uint8Array(req.data);
      const written = f.sync.write(bytes, { at: f.at });
      if (written !== bytes.length) throw new DOMException("short write", "QuotaExceededError");
      f.at += written;
      f.crc = crc32(bytes, f.crc);
      return undefined;
    }
    case "close": {
      const f = open.get(req.handle);
      if (!f) return undefined;
      open.delete(req.handle);
      f.sync.flush();
      f.sync.close();
      return f.crc;
    }
    case "abort": {
      const f = open.get(req.handle);
      if (!f) return undefined;
      open.delete(req.handle);
      f.sync.close();
      await f.dir.removeEntry(f.name).catch(() => {});
      return undefined;
    }
  }
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<StagingRequest>) => void) | null;
  postMessage(message: StagingResponse): void;
};

// One request at a time, so writes land in order.
let chain: Promise<void> = Promise.resolve();
scope.onmessage = (e) => {
  const req = e.data;
  chain = chain.then(async () => {
    try {
      const value = await handle(req);
      scope.postMessage(
        value === undefined ? { id: req.id, ok: true } : { id: req.id, ok: true, value },
      );
    } catch (err) {
      const error = err as { name?: string; message?: string };
      scope.postMessage({
        id: req.id,
        ok: false,
        name: error.name ?? "Error",
        message: String(error.message ?? err),
      });
    }
  });
};
