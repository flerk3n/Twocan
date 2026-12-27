import { type ReactNode, useEffect, useRef, useState } from "react";
import branchArt from "@/assets/toucan-branch.webp";
import flyingArt from "@/assets/toucan-flying.webp";
import { copy } from "@/copy";
import { cn } from "@/lib/utils";
import type { JourneyScene, Mood } from "@/scene/journey-scene";

/** Which half of the screen each part of the story sits on, so it never covers the bird. */
const SIDES = ["left", "right", "left", "left"] as const;

/** Loads faster than this show no loader, only the sun the scene fades in around. */
const PATIENCE_MS = 400;

const RETRY_MS = [1500, 3000, 6000, 12_000];

/**
 * Loads the 3D code, trying again if that fails. For a minute after a deploy the host can answer
 * a brand-new file with the home page instead, and connections drop for a moment all the time.
 */
async function loadScene(): Promise<typeof import("@/scene/journey-scene")> {
  for (const wait of RETRY_MS) {
    try {
      return await import("@/scene/journey-scene");
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return import("@/scene/journey-scene");
}

/** The visitor asked for less data, or has too little to spend 150 KB on scenery. */
function savesData(): boolean {
  const c = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  return c?.saveData === true || c?.effectiveType === "2g" || c?.effectiveType === "slow-2g";
}

/**
 * The first screen and the flight below it. One canvas stays put behind both while the page
 * scrolls; the scroll position flies the toucan from the sender's branch to the receiver's.
 */
export function Journey({
  mood,
  story,
  children,
}: {
  mood: Mood;
  /** The scroll story. Hidden while a transfer is set up, so the page is about that alone. */
  story: boolean;
  children: ReactNode;
}) {
  const track = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<JourneyScene | null>(null);
  const [state, setState] = useState<"loading" | "live" | "fallback">("loading");
  const [slow, setSlow] = useState(false);
  const moodRef = useRef(mood);
  moodRef.current = mood;

  useEffect(() => {
    const el = canvas.current;
    const root = track.current;
    if (!el || !root) return;
    let gone = false;
    const cleanups: (() => void)[] = [];
    const listen = <K extends keyof WindowEventMap>(
      type: K,
      fn: (e: WindowEventMap[K]) => void,
    ) => {
      window.addEventListener(type, fn, { passive: true });
      cleanups.push(() => window.removeEventListener(type, fn));
    };

    const start = async () => {
      if (savesData()) {
        setState("fallback");
        return;
      }
      try {
        const { JourneyScene } = await loadScene();
        if (gone) return;
        const live = new JourneyScene(el, {
          dark: document.documentElement.classList.contains("dark"),
          reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
          onTooSlow: () => setState("fallback"),
        });
        scene.current = live;
        cleanups.push(() => {
          scene.current = null;
          live.dispose();
        });
        live.setMood(moodRef.current);

        const measure = () => live.resize(el.clientWidth, el.clientHeight, devicePixelRatio);
        const sizes = new ResizeObserver(measure);
        sizes.observe(el);
        const seen = new IntersectionObserver(([e]) => live.setVisible(e?.isIntersecting ?? false));
        seen.observe(el);
        const theme = new MutationObserver(() =>
          live.setDark(document.documentElement.classList.contains("dark")),
        );
        theme.observe(document.documentElement, { attributeFilter: ["class"] });
        cleanups.push(
          () => sizes.disconnect(),
          () => seen.disconnect(),
          () => theme.disconnect(),
        );

        listen("pointermove", (e) => {
          if (e.pointerType === "mouse")
            live.setPointer((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
        });
        measure();
        onScroll();
        setState("live");
      } catch {
        // No usable WebGL, or the code never arrived: a still picture takes its place.
        if (!gone) setState("fallback");
      }
    };

    // Which section is in the middle of the screen, as a fraction: 0 is the first screen, 4 the
    // landing. The first one counts as centred at the top of the page, however tall it is.
    const onScroll = () => {
      const centres = [...root.querySelectorAll<HTMLElement>("[data-stop]")].map((el, i) => {
        const box = el.getBoundingClientRect();
        return i === 0 ? 0 : box.top + scrollY + box.height / 2 - innerHeight / 2;
      });
      const last = centres.length - 1;
      let stage = last;
      for (let i = 0; i < last; i++) {
        const [from, to] = [centres[i] as number, centres[i + 1] as number];
        if (scrollY >= to) continue;
        stage = i + Math.max(0, (scrollY - from) / Math.max(1, to - from));
        break;
      }
      root.style.setProperty("--trip", String(last > 0 ? stage / last : 0));
      scene.current?.setStage(stage);
    };
    listen("scroll", onScroll);
    listen("resize", onScroll);
    onScroll();

    const patience = setTimeout(() => setSlow(true), PATIENCE_MS);
    cleanups.push(() => clearTimeout(patience));
    // After the page itself has painted and settled.
    const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 200));
    idle(() => void start(), { timeout: 1200 });
    return () => {
      gone = true;
      for (const fn of cleanups.splice(0)) fn();
    };
  }, []);

  useEffect(() => scene.current?.setMood(mood), [mood]);

  // Files can be dropped anywhere along the story; the card that takes them is at the top.
  useEffect(() => {
    if (!story) window.scrollTo({ top: 0 });
    window.dispatchEvent(new Event("scroll"));
  }, [story]);

  return (
    <div ref={track} className="relative isolate">
      <div className="pointer-events-none absolute inset-0 -z-10">
        <div className="sticky top-0 h-svh overflow-hidden bg-sky">
          {/* Stays under the scene, which draws its own sun in the same place. */}
          <div
            aria-hidden="true"
            className={cn(
              "scene-sun transition-opacity delay-700 duration-300",
              state === "live" && "opacity-0",
            )}
          >
            {state === "loading" && slow && (
              <div className="scene-orbit" data-testid="scene-loader">
                <img src={flyingArt} alt="" className="toucan-edge" />
              </div>
            )}
          </div>
          <canvas
            ref={canvas}
            role="img"
            aria-label={copy.home.sceneAlt}
            data-testid="scene"
            data-scene={state}
            className={cn(
              "relative size-full transition-opacity duration-700",
              state === "live" ? "opacity-100" : "opacity-0",
            )}
          />
          {state === "fallback" && (
            <img
              src={branchArt}
              alt=""
              className="absolute top-[33svh] right-0 w-[86vw] max-w-3xl lg:top-[24vh] lg:w-[52vw]"
            />
          )}
        </div>
      </div>
      <div data-stop="">{children}</div>
      {story &&
        copy.trip.map((part, i) => (
          <section
            key={part.title}
            data-stop=""
            className={cn(
              "mx-auto flex min-h-svh max-w-7xl items-end px-5 pb-[8svh] lg:min-h-[125svh] lg:items-center lg:px-10 lg:pb-0",
              SIDES[i] === "right" && "lg:justify-end",
            )}
          >
            <div className="sheet w-full max-w-md px-7 pt-8 pb-8 sm:px-9">
              <h2 className="pr-6 font-bold text-3xl leading-[1.05] tracking-[-0.02em] sm:text-[2.6rem]">
                {part.title}
              </h2>
              <p className="mt-4 text-[17px] text-muted-foreground leading-relaxed">{part.body}</p>
            </div>
          </section>
        ))}
    </div>
  );
}
