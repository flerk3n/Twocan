import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** A page with its corner folded over, like the one the toucan carries. */
export function Card({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("sheet text-card-foreground", className)} {...props} />;
}
