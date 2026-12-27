import { Link } from "@tanstack/react-router";
import { Logo } from "@/components/brand/logo";
import { GithubIcon } from "@/components/github-icon";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { copy } from "@/copy";

export function SiteHeader() {
  return (
    <header className="absolute inset-x-0 top-0 z-40">
      <div className="mx-auto flex h-20 max-w-7xl items-center justify-between px-5 lg:px-10">
        <Link to="/" className="rounded-lg">
          <Logo />
        </Link>
        <nav className="flex items-center gap-0.5">
          <Button variant="onSky" size="md" className="max-[380px]:hidden" asChild>
            <Link to="/receive">{copy.nav.receive}</Link>
          </Button>
          <Button variant="onSky" size="icon" asChild>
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
