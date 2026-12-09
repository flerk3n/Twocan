import { Plus, Upload } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { copy } from "@/copy";
import { cn } from "@/lib/utils";
import type { PickedFile } from "@/storage/files";

const toPicked = (files: Iterable<File>): PickedFile[] =>
  [...files].map((file) => ({ file, path: file.name }));

/**
 * File input plus page-wide drag and drop and paste (SEL-1). Folders arrive in M4 (SEL-3);
 * dropped directories are skipped here because a `File` for a folder has no readable bytes.
 */
export function useFileDrop(onFiles: (files: PickedFile[]) => void, enabled = true): boolean {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;

  useEffect(() => {
    if (!enabled) return;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = () => {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      const items = [...(e.dataTransfer?.items ?? [])];
      const files = items
        .filter((i) => i.kind === "file" && !i.webkitGetAsEntry()?.isDirectory)
        .map((i) => i.getAsFile())
        .filter((f): f is File => f !== null);
      if (files.length > 0) onFilesRef.current(toPicked(files));
    };
    const paste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length > 0) onFilesRef.current(toPicked(files));
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  }, [enabled]);

  return dragging;
}

export function DropOverlay({ visible }: { visible: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none fixed inset-0 z-50 grid place-items-center bg-background/70 backdrop-blur-sm transition-opacity duration-150",
        visible ? "opacity-100" : "opacity-0",
      )}
    >
      <div className="rounded-2xl border-2 border-primary border-dashed bg-card px-10 py-8 font-semibold text-lg shadow-xl">
        {copy.home.dropOverlay}
      </div>
    </div>
  );
}

export function FileInputButton({
  onFiles,
  children,
  variant = "primary",
  size = "lg",
}: {
  onFiles: (files: PickedFile[]) => void;
  children: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md" | "lg";
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        id={id}
        ref={input}
        type="file"
        multiple
        className="sr-only"
        data-testid="file-input"
        tabIndex={-1}
        onChange={(e) => {
          const files = e.currentTarget.files;
          if (files && files.length > 0) onFiles(toPicked(files));
          e.currentTarget.value = "";
        }}
      />
      <Button variant={variant} size={size} onClick={() => input.current?.click()}>
        {children}
      </Button>
    </>
  );
}

/** The empty send card: one big target. */
export function DropZone({ onFiles }: { onFiles: (files: PickedFile[]) => void }) {
  return (
    <div className="group relative flex flex-col items-center rounded-xl border border-input border-dashed bg-muted/40 px-6 py-14 text-center transition-colors hover:border-primary/50 hover:bg-primary-soft">
      <div className="mb-5 grid size-14 place-items-center rounded-2xl bg-primary-soft text-primary ring-1 ring-primary/20">
        <Upload className="size-6" aria-hidden="true" />
      </div>
      <h2 className="font-semibold text-lg tracking-tight">{copy.home.dropTitle}</h2>
      <p className="mt-1 text-muted-foreground text-sm">{copy.home.dropHint}</p>
      <div className="mt-6">
        <FileInputButton onFiles={onFiles}>{copy.home.choose}</FileInputButton>
      </div>
    </div>
  );
}

export function AddMoreButton({ onFiles }: { onFiles: (files: PickedFile[]) => void }) {
  return (
    <FileInputButton onFiles={onFiles} variant="ghost" size="sm">
      <Plus />
      {copy.files.addMore}
    </FileInputButton>
  );
}
