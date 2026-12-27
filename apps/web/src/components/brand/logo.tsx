import { cn } from "@/lib/utils";

/** A toucan's head in profile. The colours are its own in both themes. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 42 28"
      overflow="visible"
      aria-hidden="true"
      className={cn("h-7 w-auto", className)}
    >
      <circle
        cx="13"
        cy="14"
        r="12"
        fill="#14181f"
        strokeWidth="1.6"
        className="overflow-visible dark:stroke-[#8fb2cc]"
      />
      <path
        d="M22.6 14.6c.8 6-3.8 11.4-9.6 11.4-3.500 0-6.600-1.900-8.500-4.700 5.500-1.200 10.500-6.300 18.100-6.700Z"
        fill="#fdfaf0"
      />
      <path
        d="M22 5.800c9.300-2.800 17.800 1.800 19 13.200-3.700-3.300-10.500-2.700-17.400-1.700-.2-3.800-.4-7.700-1.600-11.500Z"
        fill="#ff7a1f"
      />
      <path
        d="M22 5.800c6.600-2 12.700-.2 16.200 4.800-4.900-2.800-10.200-2.900-15.200-1.100Z"
        fill="#ffc233"
      />
      <path
        d="M37.300 9.400c2.200 2.400 3.400 5.600 3.700 9.600-1.500-1.300-3.400-2-5.500-2.300.9-2.400 1.400-4.800 1.800-7.300Z"
        fill="#14181f"
      />
      <circle cx="16" cy="10.400" r="3.700" fill="#ff7a1f" />
      <circle cx="16" cy="10.400" r="2.500" fill="#2150d6" />
      <circle cx="16" cy="10.400" r="1.500" fill="#14181f" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark />
      <span className="font-bold font-display text-2xl tracking-[-0.02em]">Twocan</span>
    </span>
  );
}
