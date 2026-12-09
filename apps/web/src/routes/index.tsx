import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { Features } from "@/components/features";
import { SendFlow } from "@/components/transfer/send-flow";
import { UnsupportedBrowser } from "@/components/unsupported-browser";
import { copy } from "@/copy";
import { browserCapabilities } from "@/lib/capabilities";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  const caps = browserCapabilities();
  return (
    <div className="pb-24">
      <section className="mx-auto max-w-3xl px-5 pt-16 text-center sm:pt-24">
        <p className="inline-flex items-center gap-2 rounded-full border bg-card/70 px-3 py-1 font-medium text-muted-foreground text-xs">
          <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
          {copy.home.eyebrow}
        </p>
        <h1 className="mt-6 font-semibold text-4xl tracking-tight sm:text-[3.25rem] sm:leading-[1.08]">
          <span className="block text-balance">{copy.home.title}</span>
          <span className="block text-balance text-muted-foreground">{copy.home.titleAccent}</span>
        </h1>
        <p className="mx-auto mt-5 max-w-lg text-pretty text-muted-foreground leading-relaxed">
          {copy.home.lede}
        </p>
      </section>

      <section className="mx-auto mt-10 max-w-xl px-5" data-tier={caps.tier}>
        {caps.tier === "unsupported" ? <UnsupportedBrowser missing={caps.missing} /> : <SendFlow />}
        <p className="mt-4 text-center">
          <Link
            to="/receive"
            className="inline-flex items-center gap-1 text-muted-foreground text-sm underline-offset-4 hover:text-foreground hover:underline"
          >
            {copy.home.receive}
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Link>
        </p>
      </section>

      <div className="mt-20">
        <Features />
      </div>
    </div>
  );
}
