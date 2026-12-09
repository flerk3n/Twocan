import { ShieldAlert } from "lucide-react";
import { Card } from "@/components/ui/card";
import { copy } from "@/copy";
import type { Capability } from "@/lib/capabilities";

const BROWSERS = [
  { name: "Chrome", href: "https://www.google.com/chrome/" },
  { name: "Edge", href: "https://www.microsoft.com/edge" },
  { name: "Firefox", href: "https://www.mozilla.org/firefox/new/" },
] as const;

export function UnsupportedBrowser({ missing }: { missing: readonly Capability[] }) {
  return (
    <Card className="p-8 text-center" role="alert" data-testid="unsupported-browser">
      <div className="mx-auto mb-5 grid size-14 place-items-center rounded-2xl bg-warning/15 text-warning ring-1 ring-warning/25">
        <ShieldAlert className="size-6" aria-hidden="true" />
      </div>
      <h2 className="font-semibold text-lg tracking-tight">{copy.unsupported.title}</h2>
      <p className="mx-auto mt-2 max-w-md text-muted-foreground text-sm leading-relaxed">
        {copy.unsupported.body}
      </p>
      <p className="mt-6 font-medium text-sm">{copy.unsupported.browsers}</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {BROWSERS.map((b) => (
          <a
            key={b.name}
            href={b.href}
            target="_blank"
            rel="noreferrer noopener"
            className="rounded-lg border bg-card px-4 py-2 font-medium text-sm transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {b.name}
          </a>
        ))}
      </div>
      {missing.length > 0 && (
        <details className="mt-6 text-left text-muted-foreground text-xs">
          <summary className="cursor-pointer text-center">{copy.unsupported.details}</summary>
          <p className="mt-2 text-center font-mono">{missing.join(", ")}</p>
        </details>
      )}
    </Card>
  );
}
