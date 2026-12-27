import type { SenderWait } from "@twocan/engine";
import { Check, ChevronDown, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { copy } from "@/copy";
import { useObservable } from "@/hooks/use-observable";
import { formatBytes, formatSpeed } from "@/lib/format";
import type { PathEnd } from "@/net/path-stats";
import { type Diagnostics, type DiagView, speeds, summarize } from "@/transfer/diagnostics";
import { Sparkline } from "./bits";

const t = copy.details;

/** Collapsible readout of the connection and flow numbers, with a copyable report. */
export function DetailsPanel({ diagnostics }: { diagnostics: Diagnostics }) {
  const [open, setOpen] = useState(false);
  const view = useObservable(diagnostics.view);
  return (
    <div className="text-left" data-testid="details">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex cursor-pointer items-center gap-1 py-2 text-muted-foreground text-sm hover:text-foreground"
        aria-expanded={open}
        data-testid="details-toggle"
      >
        <ChevronDown className={open ? "size-3.5 rotate-180" : "size-3.5"} aria-hidden="true" />
        {t.toggle}
      </button>
      {open && (
        <div className="mt-2 space-y-5 rounded-2xl bg-muted p-4 text-xs" data-testid="details-body">
          {view ? <Readout view={view} /> : <p className="text-muted-foreground">{t.collecting}</p>}
          <CopyReport diagnostics={diagnostics} />
        </div>
      )}
    </div>
  );
}

function Readout({ view }: { view: DiagView }) {
  const sum = summarize(view);
  const p = view.path;
  const net = view.network;
  const ms = (v: number | null) => (v === null ? "—" : `${v} ms`);
  const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);
  return (
    <>
      <Section title={t.sections.route}>
        <Row label={t.route} value={t.connectionValue[view.connection]} id="connection" />
        {view.connectionNow !== view.connection && (
          <Row label={t.routeNow} value={t.connectionValue[view.connectionNow]} />
        )}
        <Row label={t.thisDevice} value={endLabel(p?.local ?? null)} />
        <Row label={t.otherDevice} value={endLabel(p?.remote ?? null)} />
        <Row label={t.lanes} value={String(view.lanes)} id="lanes" />
        <Row label={t.nat} value={t.natValue[net.nat]} id="nat" />
        <Row label={t.ipv6} value={t.ipv6Value(net.ipv6)} />
        <Row
          label={t.connectTime}
          value={net.connectMs === null ? "—" : `${(net.connectMs / 1000).toFixed(1)} s`}
        />
      </Section>
      <Section title={t.sections.network}>
        <Row
          label={t.rtt}
          value={ms(p?.rttMs ?? null)}
          note={
            sum.rttMin !== null && sum.rttMax !== null
              ? t.rttRange(ms(sum.rttMin), ms(sum.rttMax))
              : undefined
          }
          id="rtt"
        />
        <Row
          label={t.checks}
          value={
            p?.checksSent != null && p.checksAnswered != null
              ? t.checksValue(p.checksAnswered, p.checksSent)
              : "—"
          }
        />
        <Row label={t.overhead} value={pct(sum.wireOverhead)} note={t.overheadHint} />
        <Row label={t.average} value={formatSpeed(sum.avgBytesPerSec)} />
        <Chart label={t.speedChart} samples={speeds(view.samples)} />
        <Chart label={t.rttChart} samples={view.samples.map((s) => s.rttMs ?? 0)} />
      </Section>
      {view.sender && (
        <Section title={t.sections.sending}>
          <Row label={t.waitingOn} value={t.waitingValue[view.sender.waitingOn]} id="waiting" />
          <Row label={t.timeSplit} value={timeSplit(view.sender.timeIn)} />
          <Row
            label={t.inFlight}
            value={t.inFlightValue(
              formatBytes(view.sender.inFlight),
              formatBytes(view.sender.window),
            )}
          />
          <Row label={t.browserQueue} value={formatBytes(view.sender.buffered)} />
          <Row label={t.savingTo} value={t.savingValue(view.sink)} />
        </Section>
      )}
      {view.receiver && (
        <Section title={t.sections.receiving}>
          <Row label={t.queued} value={String(view.receiver.queued)} id="queued" />
          <Row label={t.writeTime} value={perChunk(view.receiver.writeMs, view.receiver.chunks)} />
          <Row
            label={t.decryptTime}
            value={perChunk(view.receiver.decryptMs, view.receiver.chunks)}
          />
          <Row label={t.savingTo} value={t.savingValue(view.sink)} />
        </Section>
      )}
    </>
  );
}

function endLabel(end: PathEnd | null): string {
  if (!end) return "—";
  const parts: string[] = [t.endKind[end.kind]];
  if (end.family !== "unknown" && end.family !== "hidden") parts.push(end.family);
  parts.push(end.relayProtocol ? `${end.protocol} via ${end.relayProtocol}` : end.protocol);
  return parts.join(" · ");
}

function perChunk(totalMs: number, chunks: number): string {
  return chunks > 0 ? `${(totalMs / chunks).toFixed(2)} ms` : "—";
}

function timeSplit(timeIn: Record<SenderWait, number>): string {
  const keys: SenderWait[] = ["network", "receiver", "reading", "encrypting"];
  const total = Object.values(timeIn).reduce((a, b) => a + b, 0);
  if (total <= 0) return "—";
  return keys
    .map((k) => `${t.waitingValue[k]} ${Math.round((timeIn[k] / total) * 100)}%`)
    .join(" · ");
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 font-medium text-foreground text-xs">{title}</h3>
      <dl className="space-y-1">{children}</dl>
    </section>
  );
}

function Row({
  label,
  value,
  note,
  id,
}: {
  label: string;
  value: string;
  note?: string;
  id?: string;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono tabular-nums" data-testid={id ? `details-${id}` : undefined}>
        {value}
        {note && <span className="block font-sans text-xs text-muted-foreground">{note}</span>}
      </dd>
    </div>
  );
}

function Chart({ label, samples }: { label: string; samples: readonly number[] }) {
  if (samples.length < 2) return null;
  return (
    <div className="pt-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <Sparkline samples={samples.slice(-120)} />
    </div>
  );
}

function CopyReport({ diagnostics }: { diagnostics: Diagnostics }) {
  const [copied, setCopied] = useState(false);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(diagnostics.report());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked: nothing to do; the numbers are still on screen.
    }
  };
  return (
    <div className="flex items-center justify-between gap-3 border-t pt-3">
      <p className="text-xs text-muted-foreground">{t.copyHint}</p>
      <Button variant="secondary" size="sm" onClick={onCopy} data-testid="details-copy">
        {copied ? (
          <Check className="size-3.5" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
        {copied ? t.copied : t.copy}
      </Button>
    </div>
  );
}
