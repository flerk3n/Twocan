import type { FileState } from "@twocan/engine";
import {
  Check,
  ChevronDown,
  FileArchive,
  FileAudio,
  FileCode,
  File as FileIcon,
  FileImage,
  FileText,
  FileVideo,
  Folder as FolderIcon,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { copy } from "@/copy";
import { formatBytes, percent, plural } from "@/lib/format";
import { cn } from "@/lib/utils";
import { topFolder } from "@/storage/folders";

export type FileRow = { key: string; name: string; size: number; mime: string };

const MAX_ROWS = 200;

function iconFor(mime: string, name: string) {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (mime.startsWith("image/")) return FileImage;
  if (mime.startsWith("video/")) return FileVideo;
  if (mime.startsWith("audio/")) return FileAudio;
  if (["zip", "rar", "7z", "gz", "tar", "bz2", "xz", "dmg", "iso"].includes(ext))
    return FileArchive;
  if (["js", "ts", "tsx", "json", "py", "rs", "go", "c", "cpp", "java", "sh", "sql"].includes(ext))
    return FileCode;
  if (mime.startsWith("text/") || ["pdf", "doc", "docx", "md", "rtf"].includes(ext))
    return FileText;
  return FileIcon;
}

function StateIcon({ state, size }: { state?: FileState; size: number }) {
  if (!state) return null;
  switch (state.kind) {
    case "done":
      return <Check className="size-4 text-success" aria-label="Done" />;
    case "failed":
      return <XCircle className="size-4 text-danger" aria-label="Failed" />;
    case "active":
      return (
        <span className="font-mono font-semibold text-primary-foreground text-xs tabular-nums dark:text-primary">
          {Math.floor(percent(state.bytes, size))}%
        </span>
      );
    case "saving":
      return (
        <Loader2
          className="size-4 animate-spin text-primary motion-reduce:animate-none"
          aria-label={copy.progress.saving}
        />
      );
    case "pending":
    case "skipped":
      return null;
  }
}

type Folder = { name: string; indices: number[]; size: number };
type Item = { file: number } | { folder: Folder };

/** Files on their own, and folders as one item each, in the order they first appear. */
function group(rows: readonly FileRow[]): Item[] {
  const items: Item[] = [];
  const folders = new Map<string, Folder>();
  for (const [i, r] of rows.entries()) {
    const name = topFolder(r.name);
    if (name === null) {
      items.push({ file: i });
      continue;
    }
    let folder = folders.get(name);
    if (!folder) {
      folder = { name, indices: [], size: 0 };
      folders.set(name, folder);
      items.push({ folder });
    }
    folder.indices.push(i);
    folder.size += r.size;
  }
  return items;
}

/** How far a folder's files are, as one state. */
function FolderState({
  folder,
  stateOf,
}: {
  folder: Folder;
  stateOf: (index: number) => FileState;
}) {
  let done = 0;
  let failed = 0;
  let busy = false;
  for (const i of folder.indices) {
    const { kind } = stateOf(i);
    if (kind === "done") done++;
    else if (kind === "failed") failed++;
    else if (kind === "active" || kind === "saving") busy = true;
  }
  const total = folder.indices.length;
  if (done + failed === total)
    return failed > 0 ? (
      <XCircle className="size-4 text-danger" aria-label="Failed" />
    ) : (
      <Check className="size-4 text-success" aria-label="Done" />
    );
  if (!busy && done + failed === 0) return null;
  return (
    <span className="shrink-0 font-mono font-semibold text-primary-foreground text-xs tabular-nums dark:text-primary">
      {copy.files.folderProgress(done.toLocaleString("en-US"), total.toLocaleString("en-US"))}
    </span>
  );
}

function RemoveButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={copy.files.remove(name)}
      className="-mr-2 grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <X className="size-4" />
    </button>
  );
}

const Size = ({ bytes }: { bytes: number }) => (
  <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
    {formatBytes(bytes)}
  </span>
);

/**
 * Files, and folders that open to show what is in them. Up to 200 lines at each level, then a
 * summary line. `onRemove` adds remove buttons; `stateOf` shows progress.
 */
export function FileList({
  rows,
  onRemove,
  stateOf,
  className,
}: {
  rows: readonly FileRow[];
  onRemove?: (keys: readonly string[]) => void;
  stateOf?: (index: number) => FileState;
  className?: string;
}) {
  const items = useMemo(() => group(rows), [rows]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (name: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  const fileLine = (index: number, folder?: string) => {
    const r = rows[index] as FileRow;
    const Icon = iconFor(r.mime, r.name);
    const state = stateOf?.(index);
    return (
      <li
        key={r.key}
        className={cn("flex min-h-12 items-center gap-3 px-3 py-1.5", folder && "min-h-10 pl-10")}
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm",
            state?.kind === "skipped" && "text-muted-foreground line-through",
          )}
          title={r.name}
        >
          {folder ? r.name.slice(folder.length + 1) : r.name}
        </span>
        <Size bytes={r.size} />
        <StateIcon state={state} size={r.size} />
        {onRemove && <RemoveButton name={r.name} onClick={() => onRemove([r.key])} />}
      </li>
    );
  };

  return (
    <ul
      className={cn("max-h-60 divide-y overflow-y-auto rounded-2xl bg-muted px-1", className)}
      data-testid="file-list"
    >
      {items.slice(0, MAX_ROWS).map((item) => {
        if ("file" in item) return fileLine(item.file);
        const { folder } = item;
        const expanded = open.has(folder.name);
        const count = plural(folder.indices.length, "file", "files");
        return (
          <li key={`/${folder.name}`} data-testid="folder">
            <div className="flex min-h-12 items-center gap-3 px-3 py-1.5">
              <button
                type="button"
                onClick={() => toggle(folder.name)}
                aria-expanded={expanded}
                className="-my-1.5 flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2.5 text-left"
              >
                <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 truncate text-sm" title={folder.name}>
                  {folder.name}
                </span>
                <span className="shrink-0 text-muted-foreground text-xs">
                  <span className="sr-only">{copy.files.inFolder(count)}</span>
                  <span aria-hidden="true">{count}</span>
                </span>
                <ChevronDown
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                    expanded && "rotate-180",
                  )}
                  aria-hidden="true"
                />
              </button>
              <Size bytes={folder.size} />
              {stateOf && <FolderState folder={folder} stateOf={stateOf} />}
              {onRemove && (
                <RemoveButton
                  name={folder.name}
                  onClick={() => onRemove(folder.indices.map((i) => (rows[i] as FileRow).key))}
                />
              )}
            </div>
            {expanded && (
              <ul className="divide-y border-t">
                {folder.indices.slice(0, MAX_ROWS).map((i) => fileLine(i, folder.name))}
                <Rest count={folder.indices.length - MAX_ROWS} className="pl-10" />
              </ul>
            )}
          </li>
        );
      })}
      <Rest count={items.length - MAX_ROWS} />
    </ul>
  );
}

function Rest({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <li className={cn("px-3 py-2.5 text-muted-foreground text-sm", className)}>
      {copy.offer.more(count.toLocaleString("en-US"))}
    </li>
  );
}
