import type { TransferStore } from "@twocan/engine";
import type { ErrorCode, RelayStatus } from "@twocan/protocol";
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, Radio } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { copy, errorCopy } from "@/copy";
import { useLasting } from "@/hooks/use-lasting";
import { useTransferSnapshot } from "@/hooks/use-observable";
import { useTabTitle } from "@/hooks/use-tab-title";
import { formatBytes, formatDuration, formatSpeed, percent, plural } from "@/lib/format";
import { ProgressBar } from "./bits";
import { FileList, type FileRow } from "./file-list";
import { FlightPath } from "./flight-path";

const SAVING_SHOWS_AFTER_MS = 500;

/** Shown only when the connection is relayed: what a relay is, the limit and the meter. */
export function RelayNotice({ relay, blocked }: { relay: RelayStatus; blocked?: boolean }) {
  return (
    <div
      className={blocked ? "rounded-2xl bg-danger/10 p-5" : "rounded-2xl bg-warning/10 p-5"}
      data-testid="relay-notice"
    >
      <p className="flex items-center gap-2 font-semibold">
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

/** Shown while a lost connection is being set up again. */
export function Reconnecting() {
  return (
    <div role="status" className="rounded-2xl bg-warning/10 p-5" data-testid="reconnecting">
      <p className="flex items-center gap-2 font-semibold">
        <Loader2
          className="size-4 animate-spin text-warning motion-reduce:animate-none"
          aria-hidden="true"
        />
        {copy.progress.reconnecting}
      </p>
      <p className="mt-1 text-muted-foreground text-sm">{copy.progress.reconnectingHint}</p>
    </div>
  );
}

/**
 * The step after the last byte. Browsers give no progress for it, so this only shows that work is
 * going on, and why. Small files are through before it appears.
 */
function Saving({
  side,
  name,
  last,
}: {
  side: "sender" | "receiver";
  name: string;
  last: boolean;
}) {
  return (
    <div role="status" className="animate-arrive" data-testid="saving">
      <p className="font-semibold text-lg">{copy.progress.saving}</p>
      <div className="relative mt-2 h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className="absolute inset-y-0 w-1/3 animate-sweep rounded-full bg-primary motion-reduce:w-full motion-reduce:animate-pulse" />
      </div>
      <p className="mt-2 break-words text-muted-foreground text-sm">
        {last ? copy.progress.savingHint[side] : copy.progress.savingFile(name)}
      </p>
    </div>
  );
}

/** Live progress for either side. */
export function ProgressPanel({
  store,
  rows,
  side,
  relayed,
  reconnecting,
  onCancel,
}: {
  store: TransferStore;
  rows: readonly FileRow[];
  side: "sender" | "receiver";
  relayed: boolean;
  reconnecting: boolean;
  onCancel: () => void;
}) {
  const s = useTransferSnapshot(store);
  const pct = percent(s.doneBytes, s.selectedBytes);
  const label = side === "sender" ? copy.progress.sending : copy.progress.receiving;
  const t = copy.progress;
  useTabTitle(t.tab(Math.floor(pct), label.toLowerCase()));
  const saving = useLasting(s.savingFile, SAVING_SHOWS_AFTER_MS);
  const facts = [
    [t.speed, formatSpeed(reconnecting ? 0 : s.speed)],
    [t.eta, formatDuration(reconnecting ? null : s.etaMs)],
    [label, t.of(formatBytes(s.doneBytes), formatBytes(s.selectedBytes))],
  ] as const;
  return (
    <div className="animate-arrive space-y-6" data-testid="progress">
      <div>
        <h2 className="sr-only">{label}</h2>
        <FlightPath value={pct} label={label} relayed={relayed} side={side} />
      </div>
      {saving !== null && !reconnecting ? (
        <Saving side={side} name={rows[saving]?.name ?? ""} last={s.doneBytes >= s.selectedBytes} />
      ) : (
        <dl className="flex flex-wrap justify-between gap-x-6 gap-y-3">
          {facts.map(([term, value]) => (
            <div key={term}>
              <dt className="text-muted-foreground text-sm">{term}</dt>
              <dd className="mt-0.5 font-semibold text-lg tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <FileList rows={rows} stateOf={(i) => store.fileState(i)} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground text-sm">{copy.progress.keepOpen}</p>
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
  relayed,
  actions,
  title,
  children,
}: {
  store: TransferStore;
  rows: readonly FileRow[];
  side: "sender" | "receiver";
  relayed: boolean;
  actions: ReactNode;
  title?: string;
  children?: ReactNode;
}) {
  const s = useTransferSnapshot(store);
  const [open, setOpen] = useState(false);
  const failed = s.filesFailed;
  return (
    <div className="animate-arrive space-y-6" data-testid="done" data-failed={failed}>
      <div>
        {failed === 0 ? (
          <div aria-hidden="true" className="mb-3">
            <FlightPath
              value={100}
              label={side === "sender" ? copy.done.sent : copy.done.received}
              relayed={relayed}
              side={side}
            />
          </div>
        ) : (
          <AlertTriangle className="mb-3 size-9 text-warning" aria-hidden="true" />
        )}
        <h2 className="font-bold text-4xl leading-none tracking-[-0.02em]">
          {title ?? (side === "sender" ? copy.done.sent : copy.done.received)}
        </h2>
        <p className="mt-3 text-lg">
          {copy.done.summary(plural(s.filesDone, "file", "files"), formatBytes(s.doneBytes))}
        </p>
        {failed === 0 ? (
          <p className="mt-1 flex items-center gap-1.5 text-sm text-success">
            <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
            {copy.done.verified}
          </p>
        ) : (
          <p className="mt-2 text-danger text-sm">
            {copy.done.someFailed(plural(failed, "file", "files"))}
          </p>
        )}
      </div>
      {failed > 0 && (
        <ul className="space-y-1 rounded-2xl bg-danger/10 p-4 text-sm" data-testid="failed-files">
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
          className="inline-flex cursor-pointer items-center gap-1 py-2 text-muted-foreground text-sm hover:text-foreground"
          aria-expanded={open}
        >
          <ChevronDown className={open ? "size-3.5 rotate-180" : "size-3.5"} aria-hidden="true" />
          {copy.done.hashes}
        </button>
        {open && (
          <ul
            className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-2xl bg-muted p-4 font-mono text-xs"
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
      {actions}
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
    <div className="animate-arrive space-y-6" role="alert" data-testid="error" data-code={code}>
      <div>
        <AlertTriangle className="mb-3 size-9 text-danger" aria-hidden="true" />
        <h2 className="font-bold text-3xl leading-tight tracking-[-0.02em]">{e.title}</h2>
        <p className="mt-2 max-w-md text-muted-foreground leading-relaxed">{e.body}</p>
      </div>
      <Button size="lg" onClick={onRetry}>
        {retryLabel ?? copy.actions.home}
      </Button>
    </div>
  );
}
