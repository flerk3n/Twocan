import { LogoMark } from "@/components/brand/logo";
import { copy } from "@/copy";

export function SiteFooter() {
  return (
    <footer className="bg-land text-land-muted">
      <div className="mx-auto max-w-7xl px-5 lg:px-10">
        <div className="flex flex-wrap items-center justify-between gap-3 border-land-border border-t py-8 text-sm">
          <span className="inline-flex items-center gap-2.5 font-semibold text-land-foreground">
            <LogoMark className="h-5" />
            {copy.brand}
          </span>
          <span>{copy.footer.tagline}</span>
        </div>
      </div>
    </footer>
  );
}
