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
    <Card className="p-7 sm:p-9" role="alert" data-testid="unsupported-browser">
      <h2 className="pr-6 font-bold text-3xl leading-tight tracking-[-0.02em]">
        {copy.unsupported.title}
      </h2>
      <p className="mt-3 text-muted-foreground leading-relaxed">{copy.unsupported.body}</p>
      <p className="mt-6 font-semibold">{copy.unsupported.browsers}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {BROWSERS.map((b) => (
          <a
            key={b.name}
            href={b.href}
            target="_blank"
            rel="noreferrer noopener"
            className="rounded-xl border border-input px-4 py-2.5 font-semibold text-sm hover:bg-accent"
          >
            {b.name}
          </a>
        ))}
      </div>
      {missing.length > 0 && (
        <details className="mt-6 text-muted-foreground text-sm">
          <summary className="cursor-pointer">{copy.unsupported.details}</summary>
          <p className="mt-2 font-mono">{missing.join(", ")}</p>
        </details>
      )}
    </Card>
  );
}
