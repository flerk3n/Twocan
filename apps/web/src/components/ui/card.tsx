import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "rounded-2xl border bg-card text-card-foreground shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_32px_-12px_rgb(0_0_0/0.12)] dark:shadow-[0_1px_0_0_rgb(255_255_255/0.04)_inset,0_16px_48px_-16px_rgb(0_0_0/0.6)]",
        className,
      )}
      {...props}
    />
  );
}
