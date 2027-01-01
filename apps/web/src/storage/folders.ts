import { nextAvailableName } from "@twocan/crypto";
import type { PickedFile } from "./files.ts";

/** What a drop, paste or folder dialog gave. */
export type Picked = {
  files: PickedFile[];
  /** Folders with nothing to send in them. Folders travel as the paths of their files. */
  emptyFolders: number;
  /** Files or folders the browser was not allowed to read. */
  unreadable: number;
};

/** Notes that macOS and Windows keep about a folder's window. Not something anyone sends. */
const SYSTEM_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
const isSystemFile = (path: string) =>
  SYSTEM_FILES.has(path.slice(path.lastIndexOf("/") + 1).toLowerCase());

const byPath = new Intl.Collator("en", { numeric: true }).compare;
const sorted = (files: PickedFile[]) => files.sort((a, b) => byPath(a.path, b.path));

/** Files from a file dialog, or from a folder dialog, which adds each file's path. */
export function fromInput(list: Iterable<File>): Picked {
  const files: PickedFile[] = [];
  let folder = false;
  for (const file of list) {
    if (file.webkitRelativePath) folder = true;
    const path = file.webkitRelativePath || file.name;
    if (!file.webkitRelativePath || !isSystemFile(path)) files.push({ file, path });
  }
  return {
    files: folder ? sorted(files) : files,
    emptyFolders: folder && files.length === 0 ? 1 : 0,
    unreadable: 0,
  };
}

/**
 * Files and folders from a drop or paste. The browser only answers during the event, so this
 * collects the items at once and reads folders afterwards.
 */
export function fromDataTransfer(data: DataTransfer | null): {
  hasFolders: boolean;
  picked: Promise<Picked>;
} {
  const loose: PickedFile[] = [];
  const folders: FileSystemDirectoryEntry[] = [];
  for (const item of data?.items ?? []) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      folders.push(entry as FileSystemDirectoryEntry);
      continue;
    }
    const file = item.getAsFile();
    if (file) loose.push({ file, path: file.name });
  }
  return { hasFolders: folders.length > 0, picked: readFolders(loose, folders) };
}

async function readFolders(
  loose: PickedFile[],
  folders: readonly FileSystemDirectoryEntry[],
): Promise<Picked> {
  const files = [...loose];
  let emptyFolders = 0;
  let unreadable = 0;
  for (const folder of folders) {
    const found: PickedFile[] = [];
    const missed = await walk(folder, folder.name, found);
    unreadable += missed;
    if (found.length === 0 && missed === 0) emptyFolders++;
    for (const f of sorted(found)) files.push(f);
  }
  return { files, emptyFolders, unreadable };
}

/** Collects the files below `dir`. Returns how many entries could not be read. */
async function walk(
  dir: FileSystemDirectoryEntry,
  path: string,
  found: PickedFile[],
): Promise<number> {
  const reader = dir.createReader();
  let unreadable = 0;
  for (;;) {
    let entries: FileSystemEntry[];
    try {
      entries = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    } catch {
      return unreadable + 1;
    }
    // Chrome hands over 100 at a time; an empty answer is the end.
    if (entries.length === 0) return unreadable;
    for (const entry of entries) {
      const below = `${path}/${entry.name}`;
      if (entry.isDirectory) {
        unreadable += await walk(entry as FileSystemDirectoryEntry, below, found);
      } else if (!isSystemFile(below)) {
        try {
          const file = await new Promise<File>((resolve, reject) =>
            (entry as FileSystemFileEntry).file(resolve, reject),
          );
          found.push({ file, path: below });
        } catch {
          unreadable++;
        }
      }
    }
  }
}

/** The outermost folder of a path, or null for a file on its own. */
export function topFolder(path: string): string | null {
  const slash = path.indexOf("/");
  return slash > 0 ? path.slice(0, slash) : null;
}

/** Renames added folders that share a name with one already there, so the two stay apart. */
export function keepFoldersApart(
  added: readonly PickedFile[],
  present: readonly PickedFile[],
): PickedFile[] {
  const taken = new Set(present.map((f) => topFolder(f.path)?.toLowerCase()));
  const names = new Map<string, string>();
  return added.map((f) => {
    const top = topFolder(f.path);
    if (top === null) return f;
    let name = names.get(top);
    if (name === undefined) {
      name = nextAvailableName(top, (n) => taken.has(n.toLowerCase()));
      names.set(top, name);
    }
    return name === top ? f : { ...f, path: name + f.path.slice(top.length) };
  });
}
