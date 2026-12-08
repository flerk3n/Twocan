import { Infinity as InfinityIcon, Lock, Zap } from "lucide-react";
import { copy } from "@/copy";

const ICONS = [Zap, Lock, InfinityIcon] as const;

export function Features() {
  return (
    <section className="mx-auto grid max-w-4xl gap-4 px-5 sm:grid-cols-3">
      {copy.features.map((f, i) => {
        const Icon = ICONS[i] ?? Zap;
        return (
          <div key={f.title} className="rounded-xl border bg-card/60 p-5">
            <Icon className="size-5 text-primary" aria-hidden="true" />
            <h3 className="mt-3 font-semibold tracking-tight">{f.title}</h3>
            <p className="mt-1 text-muted-foreground text-sm leading-relaxed">{f.body}</p>
          </div>
        );
      })}
    </section>
  );
}
