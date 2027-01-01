import { Link } from "@tanstack/react-router";
import { FolderOpen, FolderPlus, Plus } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { copy } from "@/copy";
import { cn } from "@/lib/utils";
import { fromDataTransfer, fromInput, type Picked } from "@/storage/folders";

/** Phones without folder access leave the folder button out. */
const canPickFolders = "webkitdirectory" in HTMLInputElement.prototype;

type DropState = "idle" | "dragging" | "reading";

/** Page-wide drag and drop and paste, of files and folders. */
export function useFileDrop(onPicked: (picked: Picked) => void, enabled = true): DropState {
  const [state, setState] = useState<DropState>("idle");
  const depth = useRef(0);
  const onPickedRef = useRef(onPicked);
  onPickedRef.current = onPicked;

  useEffect(() => {
    if (!enabled) return;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const take = async (data: DataTransfer | null) => {
      const { hasFolders, picked } = fromDataTransfer(data);
      // A big folder takes a moment to go through.
      setState(hasFolders ? "reading" : "idle");
      const result = await picked;
      setState("idle");
      onPickedRef.current(result);
    };
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      setState("dragging");
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = () => {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setState("idle");
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      void take(e.dataTransfer);
    };
    const paste = (e: ClipboardEvent) => {
      if (e.clipboardData?.files.length) void take(e.clipboardData);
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

  return state;
}

export function DropOverlay({ state }: { state: DropState }) {
  const visible = state !== "idle";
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
        {state === "reading" ? copy.home.readingFolder : copy.home.dropOverlay}
      </p>
    </div>
  );
}

export function FileInputButton({
  onPicked,
  folder = false,
  children,
  variant = "primary",
  size = "lg",
  className,
  main = false,
  label,
}: {
  onPicked: (picked: Picked) => void;
  /** Opens a folder dialog instead of a file dialog. */
  folder?: boolean;
  children: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
  /** The page's own "Choose files", which other buttons can point to. */
  main?: boolean;
  /** For screen readers, where the text alone says too little. */
  label?: string;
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
        data-testid={folder ? "folder-input" : "file-input"}
        {...(folder ? { webkitdirectory: "" } : {})}
        tabIndex={-1}
        onChange={(e) => {
          const files = e.currentTarget.files;
          if (files && files.length > 0) onPicked(fromInput(files));
          e.currentTarget.value = "";
        }}
      />
      <Button
        variant={variant}
        size={size}
        className={className}
        aria-label={label}
        data-choose-files={main ? "" : undefined}
        onClick={() => input.current?.click()}
      >
        {children}
      </Button>
    </>
  );
}

/** Goes next to a button for files. Nothing where the browser cannot pick folders. */
export function FolderButton({
  onPicked,
  size = "lg",
}: {
  onPicked: (picked: Picked) => void;
  size?: "lg" | "xl";
}) {
  if (!canPickFolders) return null;
  return (
    <FileInputButton
      onPicked={onPicked}
      folder
      variant="secondary"
      size={size}
      className="px-5"
      label={copy.home.chooseFolder}
    >
      <FolderOpen className="size-5!" />
      {copy.home.folder}
    </FileInputButton>
  );
}

/** The empty send card: pick files, or go and receive some. */
export function DropZone({ onPicked }: { onPicked: (picked: Picked) => void }) {
  return (
    <div className="px-7 pt-8 pb-6 sm:px-9">
      <h2 className="font-bold text-3xl tracking-[-0.02em]">{copy.home.dropTitle}</h2>
      <p className="mt-1.5 text-muted-foreground">{copy.home.dropHint}</p>
      <div className="mt-6 flex gap-2.5">
        <FileInputButton onPicked={onPicked} size="xl" className="min-w-0 flex-1" main>
          {copy.home.choose}
        </FileInputButton>
        <FolderButton onPicked={onPicked} size="xl" />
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

export function AddMoreButtons({ onPicked }: { onPicked: (picked: Picked) => void }) {
  return (
    <div className="-mr-3 flex">
      <FileInputButton onPicked={onPicked} variant="ghost" size="sm">
        <Plus />
        {copy.files.addMore}
      </FileInputButton>
      {canPickFolders && (
        <FileInputButton
          onPicked={onPicked}
          folder
          variant="ghost"
          size="sm"
          label={copy.files.addFolder}
        >
          <FolderPlus />
          <span className="max-sm:hidden">{copy.files.addFolder}</span>
        </FileInputButton>
      )}
    </div>
  );
}
