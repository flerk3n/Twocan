import { Link } from "@tanstack/react-router";
import { Logo } from "@/components/brand/logo";
import { GithubIcon } from "@/components/github-icon";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { copy } from "@/copy";

export function SiteHeader() {
  return (
    <header className="relative z-40">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
        <Link
          to="/"
          className="rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <Logo />
        </Link>
        <nav className="flex items-center gap-1">
          <Button variant="ghost" size="icon" asChild>
            <a
              href="https://github.com/flerk3n/Twocan"
              target="_blank"
              rel="noreferrer noopener"
              aria-label={copy.nav.source}
              title={copy.nav.source}
            >
              <GithubIcon />
            </a>
          </Button>
          <ThemeToggle />
        </nav>
      </div>
    </header>
  );
}
