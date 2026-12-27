import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Ground } from "@/components/landing/ground";
import { Journey } from "@/components/landing/journey";
import { SendFlow, type SendMood } from "@/components/transfer/send-flow";
import { UnsupportedBrowser } from "@/components/unsupported-browser";
import { copy } from "@/copy";
import { browserCapabilities } from "@/lib/capabilities";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  const caps = browserCapabilities();
  const [mood, setMood] = useState<SendMood>("idle");
  // Once there are files, the page is about this transfer and nothing else.
  const browsing = mood === "idle" || mood === "reach";
  return (
    <>
      <Journey mood={mood} story={browsing}>
        {/* On phones the bird stands between the headline and the card; on wider screens, beside. */}
        <div className="mx-auto flex min-h-svh max-w-7xl flex-col px-4 pt-24 pb-6 sm:px-5 lg:justify-center lg:px-10 lg:pb-16">
          <div className="flex flex-1 flex-col lg:w-[min(46%,34rem)] lg:flex-none">
            <h1
              className={cn(
                "font-extrabold tracking-[-0.035em]",
                browsing
                  ? "text-[2.9rem]/[0.94] sm:text-7xl/[0.94] xl:text-[5.25rem]/[0.94]"
                  : "text-3xl/none sm:text-4xl/none",
              )}
            >
              {copy.home.title}
            </h1>
            {browsing && (
              <p className="mt-4 max-w-md text-pretty font-medium text-lg/snug sm:text-xl/snug lg:mt-5">
                {copy.home.lede}
              </p>
            )}
            {browsing && <div aria-hidden="true" className="min-h-64 flex-1 lg:hidden" />}
            <div className="mt-6 lg:mt-7" data-tier={caps.tier}>
              {caps.tier === "unsupported" ? (
                <UnsupportedBrowser missing={caps.missing} />
              ) : (
                <SendFlow onMood={setMood} />
              )}
            </div>
          </div>
        </div>
      </Journey>
      {browsing && <Ground />}
    </>
  );
}
