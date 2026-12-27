import type { FileState } from "@twocan/engine";
import {
  Check,
  FileArchive,
  FileAudio,
  FileCode,
  File as FileIcon,
  FileImage,
  FileText,
  FileVideo,
  X,
  XCircle,
} from "lucide-react";
import { copy } from "@/copy";
import { formatBytes, percent } from "@/lib/format";
import { cn } from "@/lib/utils";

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
    case "pending":
    case "skipped":
      return null;
  }
}

/**
 * Up to 200 rows, then a summary line (a virtualized list is planned). `onRemove` adds remove
 * buttons; `stateOf` shows per-file progress.
 */
export function FileList({
  rows,
  onRemove,
  stateOf,
  className,
}: {
  rows: readonly FileRow[];
  onRemove?: (key: string) => void;
  stateOf?: (index: number) => FileState;
  className?: string;
}) {
  const shown = rows.slice(0, MAX_ROWS);
  return (
    <ul
      className={cn("max-h-60 divide-y overflow-y-auto rounded-2xl bg-muted px-1", className)}
      data-testid="file-list"
    >
      {shown.map((r, i) => {
        const Icon = iconFor(r.mime, r.name);
        const state = stateOf?.(i);
        return (
          <li key={r.key} className="flex min-h-12 items-center gap-3 px-3 py-1.5">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm",
                state?.kind === "skipped" && "text-muted-foreground line-through",
              )}
              title={r.name}
            >
              {r.name}
            </span>
            <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
              {formatBytes(r.size)}
            </span>
            <StateIcon state={state} size={r.size} />
            {onRemove && (
              <button
                type="button"
                onClick={() => onRemove(r.key)}
                aria-label={copy.files.remove(r.name)}
                className="-mr-2 grid size-9 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            )}
          </li>
        );
      })}
      {rows.length > MAX_ROWS && (
        <li className="px-3 py-2.5 text-muted-foreground text-sm">
          {copy.offer.more((rows.length - MAX_ROWS).toLocaleString("en-US"))}
        </li>
      )}
    </ul>
  );
}
