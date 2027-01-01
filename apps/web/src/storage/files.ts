import { nextAvailableName } from "@twocan/crypto";
import type { FileSink, FileSource, IncomingFile, SendFile, SinkFactory } from "@twocan/engine";

/**
 * Browser sources and sinks. Reading a `File` that changed on disk
 * rejects with `NotReadableError`, which the engine reports as `E_SOURCE_CHANGED`.
 */

export function fileSource(file: File): FileSource {
  return {
    async read(offset, length) {
      return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    },
  };
}

/** A picked or dropped file, with its path inside a dropped folder if any. */
export type PickedFile = { file: File; path: string };

export function toSendFiles(picked: readonly PickedFile[]): SendFile[] {
  return picked.map(({ file, path }) => ({
    path,
    size: file.size,
    mime: file.type,
    lastModified: file.lastModified,
    source: fileSource(file),
  }));
}

/** Where the receiver saves: one file through a save dialog, or many into a folder. */
export type SaveTarget =
  | { kind: "file"; handle: FileSystemFileHandle }
  | { kind: "directory"; handle: FileSystemDirectoryHandle };

type Picker = {
  showSaveFilePicker(options?: { suggestedName?: string }): Promise<FileSystemFileHandle>;
  showDirectoryPicker(options?: {
    mode?: "read" | "readwrite";
    id?: string;
  }): Promise<FileSystemDirectoryHandle>;
};

/** Opens the right picker for the offer. Rejects with `AbortError` if dismissed. */
export async function pickSaveTarget(files: readonly IncomingFile[]): Promise<SaveTarget> {
  const w = window as unknown as Picker;
  const only = files.length === 1 ? files[0] : undefined;
  if (only && only.segments.length === 1) {
    const handle = await w.showSaveFilePicker({ suggestedName: only.segments[0] });
    return { kind: "file", handle };
  }
  const handle = await w.showDirectoryPicker({ mode: "readwrite", id: "twocan-receive" });
  return { kind: "directory", handle };
}

/**
 * New names for files and folders of this batch whose name is already taken in `names`. Only the
 * outermost name matters: what is inside a folder with a new name cannot be in the way.
 */
export function freeNames(
  files: readonly IncomingFile[],
  names: Iterable<string>,
): Map<string, string> {
  const key = (name: string) => name.normalize("NFC").toLowerCase();
  const onDisk = new Set<string>();
  for (const name of names) onDisk.add(key(name));
  const tops = new Set(files.map((f) => f.segments[0] as string));
  const taken = new Set([...onDisk, ...[...tops].map(key)]);
  const renamed = new Map<string, string>();
  for (const top of tops) {
    if (!onDisk.has(key(top))) continue;
    const name = nextAvailableName(top, (n) => taken.has(key(n)));
    taken.add(key(name));
    renamed.set(top, name);
  }
  return renamed;
}

/**
 * Writes straight to disk. Aborted files leave nothing behind. In a folder, nothing that is
 * already there is replaced; the save dialog for a single file asks about that itself.
 */
export async function diskSinks(
  target: SaveTarget,
  files: readonly IncomingFile[],
): Promise<SinkFactory> {
  const renamed =
    target.kind === "directory" ? freeNames(files, await listNames(target.handle)) : new Map();
  return {
    async open(file) {
      if (target.kind === "file")
        return writableSink(target.handle, { remove: () => removeHandle(target.handle) });
      let dir = target.handle;
      const [top = "", ...below] = file.segments;
      const segments = [renamed.get(top) ?? top, ...below];
      for (const name of segments.slice(0, -1))
        dir = await dir.getDirectoryHandle(name, { create: true });
      const name = segments.at(-1) as string;
      const handle = await dir.getFileHandle(name, { create: true });
      return writableSink(handle, { remove: () => dir.removeEntry(name) });
    },
  };
}

async function listNames(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const names: string[] = [];
  const { keys } = dir as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
  for await (const name of keys.call(dir)) names.push(name);
  return names;
}

/**
 * The save dialog creates an empty file as soon as the user picks a name, so an aborted
 * single-file receive must delete it. Chromium's `FileSystemHandle.remove()` does that.
 */
async function removeHandle(handle: FileSystemFileHandle): Promise<void> {
  const remove = (handle as FileSystemFileHandle & { remove?: () => Promise<void> }).remove;
  if (remove) await remove.call(handle);
}

async function writableSink(
  handle: FileSystemFileHandle,
  created: { remove: () => Promise<void> },
): Promise<FileSink> {
  const writable = await handle.createWritable({ keepExistingData: false });
  let done = false;
  return {
    write: (chunk) => writable.write(chunk as Uint8Array<ArrayBuffer>),
    async commit() {
      done = true;
      await writable.close();
    },
    async abort() {
      if (done) return;
      done = true;
      await writable.abort().catch(() => {});
      // The (empty) entry already exists in both modes; remove it.
      await created.remove().catch(() => {});
    },
  };
}
