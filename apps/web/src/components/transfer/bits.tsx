import type { SasEmoji } from "@twocan/crypto";
import type { ConnectionType } from "@twocan/protocol";
import { ArrowLeftRight, Loader2, Radio, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { copy } from "@/copy";
import { cn } from "@/lib/utils";

/** The 4-emoji verification code, large enough to compare over a call. */
export function SasCode({ sas }: { sas: readonly SasEmoji[] }) {
  return (
    <div className="animate-arrive rounded-2xl bg-cobalt-soft px-4 py-3.5" data-testid="sas">
      <p className="flex items-center gap-2 font-semibold text-sm">
        <ShieldCheck className="size-[18px] shrink-0 text-cobalt" aria-hidden="true" />
        {copy.verify.title}
      </p>
      <ul className="mt-2.5 grid grid-cols-4 gap-2" aria-label={sas.map((s) => s.name).join(", ")}>
        {sas.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: always 4 fixed positions; the same emoji may repeat
          <li key={i} className="flex min-w-0 flex-col items-center gap-1.5">
            <span className="text-[2rem] leading-none" aria-hidden="true">
              {s.emoji}
            </span>
            <span className="text-center text-xs">{s.name}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2.5 text-pretty text-sm">{copy.verify.hint}</p>
    </div>
  );
}

export function ConnectionBadge({ connection }: { connection: ConnectionType }) {
  const relayed = connection.startsWith("relay");
  return (
    <span
      title={relayed ? copy.connection.relayHint : copy.connection.directHint}
      data-testid="connection"
      data-connection={connection}
      className={cn(
        "inline-flex items-center gap-1.5 font-semibold text-sm",
        relayed ? "text-warning" : "text-success",
      )}
    >
      {relayed ? (
        <Radio className="size-4" aria-hidden="true" />
      ) : (
        <ArrowLeftRight className="size-4" aria-hidden="true" />
      )}
      {relayed ? copy.connection.relay : copy.connection.direct}
    </span>
  );
}

/** A status line with a spinner, announced to screen readers. */
export function Status({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="inline-flex items-center gap-2 font-medium text-sm">
      <Loader2
        className="size-4 animate-spin text-primary motion-reduce:animate-none"
        aria-hidden="true"
      />
      {children}
    </p>
  );
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out motion-reduce:transition-none"
        style={{ width: `${value}%` }}
      />
    </div>
  );
}

/** Live throughput sparkline from recent speed samples. */
export function Sparkline({ samples }: { samples: readonly number[] }) {
  if (samples.length < 2) return <div className="h-10" />;
  const max = Math.max(...samples, 1);
  const w = 100;
  const h = 32;
  const step = w / (samples.length - 1);
  const points = samples.map(
    (v, i) => `${(i * step).toFixed(2)},${(h - (v / max) * (h - 2) - 1).toFixed(2)}`,
  );
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className="h-10 w-full text-primary"
      aria-hidden="true"
    >
      <polyline
        points={`0,${h} ${points.join(" ")} ${w},${h}`}
        className="fill-primary/10"
        stroke="none"
      />
      <polyline
        points={points.join(" ")}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
