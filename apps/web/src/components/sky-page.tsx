import type { ReactNode } from "react";
import sittingArt from "@/assets/toucan-sitting.webp";
import { HillEdge } from "@/components/landing/ground";
import { cn } from "@/lib/utils";

/** The quiet version of the landing page's sky, for screens where someone has a task to do. */
export function SkyPage({ perched = true, children }: { perched?: boolean; children: ReactNode }) {
  return (
    <div className="relative isolate bg-sky">
      <section
        className={cn(
          "mx-auto min-h-[calc(100svh-5rem)] max-w-xl px-4 pb-44 sm:px-5",
          perched ? "pt-[11.5rem]" : "pt-28",
        )}
      >
        <div className="relative">
          {perched && (
            <img
              src={sittingArt}
              alt=""
              width={420}
              height={396}
              // Its feet rest on the card's top edge; the tail hangs down behind.
              className="toucan-edge absolute bottom-full left-6 -z-10 w-28 translate-y-[18px]"
            />
          )}
          {children}
        </div>
      </section>
      <div className="absolute inset-x-0 bottom-0 -z-10">
        <HillEdge />
      </div>
    </div>
  );
}
