import { Link } from "@tanstack/react-router";
import { Check, X } from "lucide-react";
import pairArt from "@/assets/toucan-pair.webp";
import { Button } from "@/components/ui/button";
import { copy } from "@/copy";
import { WaitLess } from "./wait-less";

/** Everything below the flight, standing on the ground it lands on. */
export function Ground() {
  return (
    <div className="relative bg-land text-land-foreground">
      <HillEdge />
      <div className="space-y-32 pt-14 pb-28 sm:space-y-40 sm:pt-20">
        <WaitLess />
        <Privacy />
        <Limits />
        <Closing />
      </div>
    </div>
  );
}

/** The hilltop the page scrolls down behind. */
export function HillEdge() {
  return (
    <svg
      viewBox="0 0 1440 120"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="absolute inset-x-0 bottom-full -mb-px h-16 w-full text-land sm:h-28"
    >
      <path
        fill="currentColor"
        d="M0 120V74C150 30 330 14 520 40c190 26 300 62 480 44 170-17 300-62 440-52v88Z"
      />
    </svg>
  );
}

function Privacy() {
  const t = copy.privacy;
  return (
    <section className="mx-auto max-w-7xl px-5 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
        <div>
          <h2 className="font-bold text-4xl leading-[1.02] tracking-[-0.025em] sm:text-5xl">
            {t.title}
          </h2>
          <p className="mt-4 text-land-muted text-lg">{t.body}</p>
        </div>
        <a
          href="https://github.com/flerk3n/Twocan"
          target="_blank"
          rel="noreferrer noopener"
          className="font-medium underline decoration-2 decoration-primary underline-offset-[6px] hover:decoration-mango"
        >
          {t.source}
        </a>
      </div>
      <div className="mt-10 grid gap-x-16 gap-y-10 rounded-[28px] bg-land-raised p-7 sm:p-10 md:grid-cols-2">
        <Facts title={t.seesTitle} items={t.sees} seen />
        <Facts title={t.neverTitle} items={t.never} />
      </div>
    </section>
  );
}

function Facts({
  title,
  items,
  seen = false,
}: {
  title: string;
  items: readonly string[];
  seen?: boolean;
}) {
  const Icon = seen ? Check : X;
  return (
    <div>
      <h3 className="font-semibold text-xl">{title}</h3>
      <ul className="mt-4 space-y-3 text-lg leading-snug">
        {items.map((item) => (
          <li key={item} className="flex gap-3">
            <Icon
              className={
                seen ? "mt-1 size-5 shrink-0 text-land-muted" : "mt-1 size-5 shrink-0 text-mango"
              }
              strokeWidth={2.5}
              aria-hidden="true"
            />
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Limits() {
  const t = copy.limits;
  return (
    <section className="mx-auto grid max-w-7xl gap-x-16 gap-y-8 px-5 lg:grid-cols-[5fr_7fr] lg:px-10">
      <h2 className="font-bold text-4xl leading-[1.02] tracking-[-0.025em] sm:text-5xl">
        {t.title}
      </h2>
      <dl className="divide-y divide-land-border">
        {t.rows.map((r) => (
          <div
            key={r.term}
            className="grid gap-x-8 gap-y-1 border-land-border py-5 first:pt-1 sm:grid-cols-[2fr_3fr]"
          >
            <dt className="font-semibold text-lg">{r.term}</dt>
            <dd className="text-land-muted leading-relaxed">{r.detail}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Closing() {
  const t = copy.closing;
  return (
    <section className="relative">
      <div className="mx-auto max-w-7xl px-5 lg:px-10 lg:py-16">
        <h2 className="max-w-lg font-extrabold text-5xl leading-[0.98] tracking-[-0.03em] sm:text-7xl">
          {t.title}
        </h2>
        <div className="mt-8 flex flex-wrap gap-3">
          <Button
            size="xl"
            onClick={() => {
              window.scrollTo({ top: 0 });
              document
                .querySelector<HTMLElement>("[data-choose-files]")
                ?.focus({ preventScroll: true });
            }}
          >
            {t.send}
          </Button>
          <Button size="xl" variant="onLand" asChild>
            <Link to="/receive">{t.receive}</Link>
          </Button>
        </div>
      </div>
      <img
        src={pairArt}
        alt=""
        width={760}
        height={363}
        loading="lazy"
        // The branch grows in from the edge of the window.
        className="mt-12 ml-auto w-[min(100%,34rem)] lg:absolute lg:right-0 lg:bottom-0 lg:mt-0 lg:w-[min(46vw,46rem)]"
      />
    </section>
  );
}
