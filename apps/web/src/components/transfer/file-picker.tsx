import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { copy } from "@/copy";
import { cn } from "@/lib/utils";
import type { PickedFile } from "@/storage/files";

const toPicked = (files: Iterable<File>): PickedFile[] =>
  [...files].map((file) => ({ file, path: file.name }));

/**
 * File input plus page-wide drag and drop and paste. Folders are not supported yet;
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
        "pointer-events-none fixed inset-0 z-50 p-3 transition-opacity duration-150",
        visible ? "opacity-100" : "opacity-0",
      )}
    >
      <svg className="size-full overflow-visible" aria-hidden="true">
        <rect
          width="100%"
          height="100%"
          rx="28"
          fill="none"
          strokeWidth="5"
          strokeDasharray="22 14"
          strokeLinecap="round"
          className={cn("stroke-primary", visible && "animate-march")}
        />
      </svg>
      <p className="absolute bottom-10 left-1/2 -translate-x-1/2 rounded-2xl bg-primary px-7 py-4 font-bold font-display text-2xl text-primary-foreground">
        {copy.home.dropOverlay}
      </p>
    </div>
  );
}

export function FileInputButton({
  onFiles,
  children,
  variant = "primary",
  size = "lg",
  className,
  main = false,
}: {
  onFiles: (files: PickedFile[]) => void;
  children: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
  /** The page's own "Choose files", which other buttons can point to. */
  main?: boolean;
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
      <Button
        variant={variant}
        size={size}
        className={className}
        data-choose-files={main ? "" : undefined}
        onClick={() => input.current?.click()}
      >
        {children}
      </Button>
    </>
  );
}

/** The empty send card: pick files, or go and receive some. */
export function DropZone({ onFiles }: { onFiles: (files: PickedFile[]) => void }) {
  return (
    <div className="px-7 pt-8 pb-6 sm:px-9">
      <h2 className="font-bold text-3xl tracking-[-0.02em]">{copy.home.dropTitle}</h2>
      <p className="mt-1.5 text-muted-foreground">{copy.home.dropHint}</p>
      <div className="mt-6">
        <FileInputButton onFiles={onFiles} size="xl" className="w-full" main>
          {copy.home.choose}
        </FileInputButton>
      </div>
      <p className="mt-5 flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-sm">
        {copy.home.haveCode}
        <Link
          to="/receive"
          className="py-1.5 font-semibold text-foreground underline decoration-2 decoration-primary underline-offset-4 hover:decoration-mango"
        >
          {copy.home.receive}
        </Link>
      </p>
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
