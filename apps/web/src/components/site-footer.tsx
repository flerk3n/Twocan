import { LogoMark } from "@/components/brand/logo";
import { copy } from "@/copy";

export function SiteFooter() {
  return (
    <footer className="border-t">
      <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-5 py-8 text-muted-foreground text-sm sm:flex-row">
        <span className="inline-flex items-center gap-2">
          <LogoMark className="size-5" />
          {copy.brand}
        </span>
        <span>{copy.footer.tagline}</span>
      </div>
    </footer>
  );
}
