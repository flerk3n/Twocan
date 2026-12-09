import type { FileSink, FileSource, IncomingFile, SendFile, SinkFactory } from "@twocan/engine";

/**
 * Browser sources and sinks (docs/ARCHITECTURE.md §8). Reading a `File` that changed on disk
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

/** Opens the right picker for the offer (D-017). Rejects with `AbortError` if dismissed. */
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

/** Writes straight to disk. Aborted files leave nothing behind (RCV-4). */
export function diskSinks(target: SaveTarget): SinkFactory {
  return {
    async open(file) {
      if (target.kind === "file")
        return writableSink(target.handle, { remove: () => removeHandle(target.handle) });
      let dir = target.handle;
      const folders = file.segments.slice(0, -1);
      for (const name of folders) dir = await dir.getDirectoryHandle(name, { create: true });
      const name = file.segments.at(-1) as string;
      const handle = await dir.getFileHandle(name, { create: true });
      return writableSink(handle, { remove: () => dir.removeEntry(name) });
    },
  };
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
      // The (empty) entry already exists in both modes; remove it (D-059, RCV-4).
      await created.remove().catch(() => {});
    },
  };
}
