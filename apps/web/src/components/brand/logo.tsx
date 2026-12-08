import { cn } from "@/lib/utils";

/** Geometric toucan mark. Body follows `currentColor`; the beak is always Beak Orange. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn("size-7", className)}>
      <rect width="32" height="32" rx="8" className="fill-foreground" />
      <circle cx="12" cy="13" r="5.5" className="fill-background" />
      <circle cx="12" cy="13" r="2" className="fill-foreground" />
      <path
        d="M16.5 10.5c4.5-.6 8.6 1.2 10 4.4-3.4 1.8-7.3 2.2-10.6 1.1z"
        className="fill-primary"
      />
      <path
        d="M10 20.5c2.6 1.6 5.6 1.9 8.3.8"
        className="stroke-background"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark />
      <span className="font-semibold text-[17px] tracking-tight">Twocan</span>
    </span>
  );
}
