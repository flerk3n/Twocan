import type { TransferStore } from "@twocan/engine";
import type { ErrorCode, RelayStatus } from "@twocan/protocol";
import { AlertTriangle, CheckCircle2, ChevronDown, Radio } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { copy, errorCopy } from "@/copy";
import { useTransferSnapshot } from "@/hooks/use-observable";
import { formatBytes, formatDuration, formatSpeed, percent, plural } from "@/lib/format";
import { ProgressBar, Sparkline } from "./bits";
import { FileList, type FileRow } from "./file-list";

/** Shown only when the connection is relayed: what a relay is, the limit and the meter. */
export function RelayNotice({ relay, blocked }: { relay: RelayStatus; blocked?: boolean }) {
  return (
    <div
      className={
        blocked
          ? "rounded-xl border border-danger/30 bg-danger/5 p-4"
          : "rounded-xl border border-warning/30 bg-warning/5 p-4"
      }
      data-testid="relay-notice"
    >
      <p className="flex items-center gap-2 font-medium text-sm">
        <Radio className="size-4 text-warning" aria-hidden="true" />
        {copy.relay.title}
      </p>
      <p className="mt-2 text-muted-foreground text-sm leading-relaxed">{copy.relay.body}</p>
      <p className="mt-2 text-sm">{copy.relay.limits(formatBytes(relay.transferLimit))}</p>
      <div className="mt-3">
        <ProgressBar value={relay.poolUsedPct} label={copy.relay.meter(`${relay.poolUsedPct}%`)} />
        <p className="mt-1.5 text-muted-foreground text-xs">
          {copy.relay.meter(`${relay.poolUsedPct}%`)}
        </p>
      </div>
      {blocked && <p className="mt-3 text-sm">{copy.relay.tips}</p>}
    </div>
  );
}

/** Live progress for either side. */
export function ProgressPanel({
  store,
  rows,
  side,
  onCancel,
}: {
  store: TransferStore;
  rows: readonly FileRow[];
  side: "sender" | "receiver";
  onCancel: () => void;
}) {
  const s = useTransferSnapshot(store);
  const [samples, setSamples] = useState<number[]>([]);
  const lastSpeed = useRef(-1);
  useEffect(() => {
    if (s.speed === lastSpeed.current) return;
    lastSpeed.current = s.speed;
    setSamples((prev) => [...prev.slice(-59), s.speed]);
  }, [s.speed]);

  const pct = percent(s.doneBytes, s.selectedBytes);
  const label = side === "sender" ? copy.progress.sending : copy.progress.receiving;
  return (
    <div className="space-y-5" data-testid="progress">
      <div>
        <div className="flex items-baseline justify-between">
          <p className="font-medium">{label}</p>
          <p className="font-mono text-muted-foreground text-sm tabular-nums">{Math.floor(pct)}%</p>
        </div>
        <div className="mt-2">
          <ProgressBar value={pct} label={label} />
        </div>
        <p className="mt-2 font-mono text-muted-foreground text-xs tabular-nums">
          {copy.progress.of(formatBytes(s.doneBytes), formatBytes(s.selectedBytes))}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border p-3">
          <p className="text-muted-foreground text-xs">{copy.progress.speed}</p>
          <p className="mt-1 font-mono font-semibold tabular-nums">{formatSpeed(s.speed)}</p>
        </div>
        <div className="rounded-xl border p-3">
          <p className="text-muted-foreground text-xs">{copy.progress.eta}</p>
          <p className="mt-1 font-mono font-semibold tabular-nums">{formatDuration(s.etaMs)}</p>
        </div>
      </div>
      <Sparkline samples={samples} />
      <FileList rows={rows} stateOf={(i) => store.fileState(i)} />
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground text-xs">{copy.progress.keepOpen}</p>
        <Button variant="secondary" size="sm" onClick={onCancel}>
          {copy.progress.cancel}
        </Button>
      </div>
    </div>
  );
}

/** Completed batch summary. */
export function DonePanel({
  store,
  rows,
  side,
  onAgain,
  title,
  children,
}: {
  store: TransferStore;
  rows: readonly FileRow[];
  side: "sender" | "receiver";
  onAgain: () => void;
  title?: string;
  children?: ReactNode;
}) {
  const s = useTransferSnapshot(store);
  const [open, setOpen] = useState(false);
  const failed = s.filesFailed;
  return (
    <div className="space-y-5 text-center" data-testid="done" data-failed={failed}>
      <div
        className={
          failed === 0
            ? "mx-auto grid size-14 place-items-center rounded-2xl bg-success/15 text-success ring-1 ring-success/25"
            : "mx-auto grid size-14 place-items-center rounded-2xl bg-warning/15 text-warning ring-1 ring-warning/25"
        }
      >
        {failed === 0 ? (
          <CheckCircle2 className="size-7" aria-hidden="true" />
        ) : (
          <AlertTriangle className="size-7" aria-hidden="true" />
        )}
      </div>
      <div>
        <h2 className="font-semibold text-xl tracking-tight">
          {title ?? (side === "sender" ? copy.done.sent : copy.done.received)}
        </h2>
        <p className="mt-1 text-muted-foreground text-sm">
          {copy.done.summary(plural(s.filesDone, "file", "files"), formatBytes(s.doneBytes))}
        </p>
        {failed === 0 ? (
          <p className="mt-1 text-muted-foreground text-xs">{copy.done.verified}</p>
        ) : (
          <p className="mt-2 text-danger text-sm">
            {copy.done.someFailed(plural(failed, "file", "files"))}
          </p>
        )}
      </div>
      {failed > 0 && (
        <ul
          className="space-y-1 rounded-xl border border-danger/20 bg-danger/5 p-3 text-left text-sm"
          data-testid="failed-files"
        >
          {rows.map((r, i) => {
            const st = store.fileState(i);
            if (st.kind !== "failed") return null;
            return (
              <li key={r.key} className="flex gap-2" data-code={st.code}>
                <span className="min-w-0 flex-1 truncate" title={r.name}>
                  {r.name}
                </span>
                <span className="shrink-0 text-muted-foreground">{errorCopy[st.code].title}</span>
              </li>
            );
          })}
        </ul>
      )}
      {children}
      <div className="text-left">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="inline-flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground"
          aria-expanded={open}
        >
          <ChevronDown className={open ? "size-3.5 rotate-180" : "size-3.5"} aria-hidden="true" />
          {copy.done.hashes}
        </button>
        {open && (
          <ul
            className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-xl border p-3 font-mono text-[11px]"
            data-testid="hashes"
          >
            {rows.map((r, i) => {
              const st = store.fileState(i);
              return (
                <li key={r.key} className="flex gap-2">
                  <span className="w-40 shrink-0 truncate text-muted-foreground" title={r.name}>
                    {r.name}
                  </span>
                  <span className="truncate">{st.kind === "done" ? st.blake3 : st.kind}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <Button onClick={onAgain}>
        {side === "sender" ? copy.done.again : copy.done.receiveAgain}
      </Button>
    </div>
  );
}

export function ErrorPanel({
  code,
  onRetry,
  retryLabel,
}: {
  code: ErrorCode;
  onRetry: () => void;
  retryLabel?: string;
}) {
  const e = errorCopy[code];
  return (
    <div className="space-y-4 text-center" role="alert" data-testid="error" data-code={code}>
      <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-danger/10 text-danger ring-1 ring-danger/20">
        <AlertTriangle className="size-6" aria-hidden="true" />
      </div>
      <div>
        <h2 className="font-semibold text-lg tracking-tight">{e.title}</h2>
        <p className="mx-auto mt-1 max-w-sm text-muted-foreground text-sm leading-relaxed">
          {e.body}
        </p>
      </div>
      <Button onClick={onRetry}>{retryLabel ?? copy.actions.home}</Button>
    </div>
  );
}
