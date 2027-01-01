import { isFinished, type Offer as OfferInfo } from "@twocan/engine";
import { Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { copy } from "@/copy";
import { useObservable, useTransferSnapshot } from "@/hooks/use-observable";
import { useTabTitle } from "@/hooks/use-tab-title";
import { useTransferGuard } from "@/hooks/use-transfer-guard";
import { browserCapabilities } from "@/lib/capabilities";
import { formatBytes, plural } from "@/lib/format";
import { downloadName, saveFile } from "@/storage/staging";
import {
  ReceiveController,
  type ReceiveState,
  type ReceiveTarget,
  type StagedBatch,
} from "@/transfer/receive-controller";
import { ConnectionBadge, SasCode, Status } from "./bits";
import { DetailsPanel } from "./details";
import { FileList, type FileRow } from "./file-list";
import { DonePanel, ErrorPanel, ProgressPanel, Reconnecting, RelayNotice } from "./panels";

/** The whole receive side, from a link or a code. */
export function ReceiveFlow({ target, onDone }: { target: ReceiveTarget; onDone: () => void }) {
  const controller = useMemo(() => new ReceiveController(target), [target]);
  useEffect(() => {
    // Deferred so React StrictMode's mount-unmount-mount in dev never joins twice.
    const t = setTimeout(() => void controller.start(), 0);
    return () => {
      clearTimeout(t);
      controller.dispose();
    };
  }, [controller]);
  const state = useObservable(controller.state);

  return (
    <Card
      className="px-5 pt-6 pb-6 sm:px-9 sm:pt-8"
      data-testid="receive-card"
      data-state={state.kind}
    >
      <Body state={state} controller={controller} onDone={onDone} />
    </Card>
  );
}

function Body({
  state,
  controller,
  onDone,
}: {
  state: ReceiveState;
  controller: ReceiveController;
  onDone: () => void;
}) {
  switch (state.kind) {
    case "joining":
      return <Status>{copy.receive.joining}</Status>;
    case "verifying":
      return <Status>{copy.receive.verifying}</Status>;
    case "connecting":
      return (
        <div className="space-y-4">
          <SasCode sas={state.sas} />
          <Status>{copy.receive.connecting}</Status>
        </div>
      );
    case "error":
      return <ErrorPanel code={state.code} onRetry={onDone} />;
    case "offer":
    case "choosing":
    case "active":
      return (
        <div className="space-y-5">
          <Connected key={state.batch} state={state} controller={controller} onDone={onDone} />
          {state.earlier.length > 0 && (
            <section className="space-y-3 border-t pt-5" data-testid="earlier">
              <h2 className="font-semibold text-lg">{copy.done.earlier}</h2>
              {state.earlier.map((staged) => (
                <StagedSave key={staged.batch} staged={staged} earlier />
              ))}
            </section>
          )}
          <DetailsPanel key={`details-${state.batch}`} diagnostics={state.diagnostics} />
        </div>
      );
  }
}

function Connected({
  state,
  controller,
  onDone,
}: {
  state: Extract<ReceiveState, { kind: "offer" | "choosing" | "active" }>;
  controller: ReceiveController;
  onDone: () => void;
}) {
  const snap = useTransferSnapshot(state.session.store);
  const phase = snap.phase;
  useTransferGuard(state.kind === "active" && !isFinished(phase));
  const rows: FileRow[] = useMemo(
    () =>
      state.offer.files.map((f) => ({
        key: String(f.idx),
        name: f.segments.join("/"),
        size: f.size,
        mime: f.mime,
      })),
    [state.offer],
  );
  const relayed = state.connection.startsWith("relay");
  const blocked = state.kind === "offer" ? state.blocked : null;

  if (phase.kind === "completed")
    return (
      <DonePanel
        store={state.session.store}
        rows={rows}
        side="receiver"
        relayed={relayed}
        title={state.staged ? copy.done.ready : undefined}
        actions={
          <div className="space-y-4">
            {state.linked && (
              <p className="text-muted-foreground text-sm" data-testid="may-follow">
                {copy.done.mayFollow}
              </p>
            )}
            <Button size="lg" variant={state.linked ? "secondary" : "primary"} onClick={onDone}>
              {state.linked ? copy.done.receiveOther : copy.done.receiveAgain}
            </Button>
          </div>
        }
      >
        {state.staged && <StagedSave staged={state.staged} />}
      </DonePanel>
    );
  if (phase.kind === "declined") return <ErrorPanel code="E_DECLINED" onRetry={onDone} />;
  if (phase.kind === "cancelled") return <ErrorPanel code="E_CANCELLED" onRetry={onDone} />;
  if (phase.kind === "failed")
    return (
      <div className="space-y-4">
        <ErrorPanel code={phase.code} onRetry={onDone} />
        {relayed && (phase.code === "E_RELAY_TOO_LARGE" || phase.code === "E_RELAY_QUOTA") && (
          <RelayNotice relay={state.relay} blocked />
        )}
      </div>
    );

  return (
    <div className="space-y-5">
      <div className="flex min-h-6 items-center justify-between pr-6">
        <ConnectionBadge connection={state.connection} />
        {state.kind === "active" && (
          <span className="text-base" title={copy.verify.title}>
            {state.sas.map((s) => s.emoji).join(" ")}
          </span>
        )}
      </div>
      {state.reconnecting && <Reconnecting />}
      {relayed && <RelayNotice relay={state.relay} blocked={blocked !== null} />}
      {state.kind === "active" ? (
        <ProgressPanel
          store={state.session.store}
          rows={rows}
          side="receiver"
          relayed={relayed}
          reconnecting={state.reconnecting}
          onCancel={() => controller.cancel()}
        />
      ) : (
        <Offer state={state} rows={rows} controller={controller} />
      )}
    </div>
  );
}

function Offer({
  state,
  rows,
  controller,
}: {
  state: Extract<ReceiveState, { kind: "offer" | "choosing" }>;
  rows: FileRow[];
  controller: ReceiveController;
}) {
  const [busy, setBusy] = useState(false);
  const blocked = state.kind === "offer" ? state.blocked : null;
  return (
    <div className="animate-arrive space-y-4" data-testid="offer">
      {state.batch > 0 && <TabTitle title={copy.offer.tab} />}
      <div>
        <h1 className="font-bold text-4xl leading-none tracking-[-0.02em]">
          {state.batch > 0 ? copy.offer.moreTitle : copy.offer.title}
        </h1>
        <p className="mt-2 font-medium text-lg" data-testid="offer-total">
          {copy.files.total(
            plural(state.offer.totalFiles, "file", "files"),
            formatBytes(state.offer.totalBytes),
          )}
        </p>
        <p className="mt-1 text-muted-foreground text-sm">{copy.offer.from}</p>
      </div>
      <FileList rows={rows} />
      <SasCode sas={state.sas} />
      {state.mode === "staged" && <StagedNote room={state.room} total={state.offer.totalBytes} />}
      {state.kind === "choosing" ? (
        <Status>{state.mode === "staged" ? copy.offer.preparing : copy.offer.choosing}</Status>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              size="lg"
              className="flex-1 max-sm:py-3"
              disabled={blocked !== null || busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await controller.accept();
                } finally {
                  setBusy(false);
                }
              }}
            >
              {state.mode === "staged" ? copy.offer.acceptStaged : copy.offer.accept}
            </Button>
            <Button
              size="lg"
              variant="secondary"
              disabled={busy}
              onClick={() => void controller.decline()}
            >
              {copy.offer.decline}
            </Button>
          </div>
          {state.mode === "disk" && (
            <p className="text-muted-foreground text-sm">{copy.offer.savePrompt}</p>
          )}
        </div>
      )}
    </div>
  );
}

/** The receiver may be on another tab when more files come. */
function TabTitle({ title }: { title: string }) {
  useTabTitle(title);
  return null;
}

/** Staged mode: how this browser saves, its space, and the Brave hint. */
function StagedNote({ room, total }: { room: number | null; total: number }) {
  const caps = browserCapabilities();
  const tight = room !== null && room < total;
  return (
    <div className="space-y-2 rounded-2xl bg-muted p-4 text-sm" data-testid="staged-note">
      <p>{copy.offer.staged}</p>
      {room !== null && (
        <p className="text-muted-foreground">{copy.offer.room(formatBytes(room))}</p>
      )}
      {tight && <p className="text-warning">{copy.offer.tooBig}</p>}
      {caps.isBrave && (
        <p className="text-muted-foreground" data-testid="brave-tip">
          {copy.offer.braveTip}
        </p>
      )}
    </div>
  );
}

/** Staged mode: each finished file is handed to the browser's downloads on a click. */
function StagedSave({ staged, earlier = false }: { staged: StagedBatch; earlier?: boolean }) {
  // Files from before must not outshine what is going on now.
  const variant = earlier ? "secondary" : "primary";
  const { staging, session, offer } = staged;
  const saved = useObservable(staged.saved);
  const markSaved = (files: OfferInfo["files"]) =>
    staged.saved.set(new Set([...staged.saved.get(), ...files.map((f) => f.idx)]));
  const [packing, setPacking] = useState(false);

  const ready = offer.files.filter((f) => session.store.fileState(f.idx).kind === "done");
  const save = async (f: OfferInfo["files"][number]) => {
    saveFile(await staging.file(f.idx), downloadName(f.segments));
    markSaved([f]);
  };
  const saveAll = async () => {
    for (const f of ready) await save(f);
  };
  const saveZip = async () => {
    setPacking(true);
    try {
      saveFile(await staging.zip(ready), zipName(ready));
      markSaved(ready);
    } finally {
      setPacking(false);
    }
  };

  if (ready.length === 0) return null;
  // Downloads cannot carry folders, a ZIP can.
  const folders = ready.some((f) => f.segments.length > 1);
  const only = ready.length === 1 && !folders ? ready[0] : undefined;
  return (
    <div className="space-y-3" data-testid="staged-save">
      {only ? (
        <Button variant={variant} size="lg" className="w-full" onClick={() => void save(only)}>
          <Download />
          {saved.has(only.idx) ? copy.done.saved : copy.done.saveOne(downloadName(only.segments))}
        </Button>
      ) : (
        <>
          <Button
            variant={variant}
            size="lg"
            className="w-full"
            disabled={packing}
            onClick={() => void (folders ? saveZip() : saveAll())}
          >
            <Download />
            {folders ? copy.done.saveZip : copy.done.saveAll}
          </Button>
          <ul className="max-h-60 divide-y overflow-y-auto rounded-2xl bg-muted text-sm">
            {ready.slice(0, MAX_SAVE_ROWS).map((f) => (
              <li key={f.idx} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate" title={f.segments.join("/")}>
                  {f.segments.join("/")}
                </span>
                <Button variant="ghost" size="sm" onClick={() => void save(f)}>
                  {saved.has(f.idx) ? copy.done.saved : copy.done.save}
                </Button>
              </li>
            ))}
            {ready.length > MAX_SAVE_ROWS && (
              <li className="px-3 py-2.5 text-muted-foreground">
                {copy.offer.more((ready.length - MAX_SAVE_ROWS).toLocaleString("en-US"))}
              </li>
            )}
          </ul>
        </>
      )}
      <p className="text-muted-foreground text-sm">
        {folders ? copy.done.zipHint : copy.done.saveHint}
      </p>
    </div>
  );
}

const MAX_SAVE_ROWS = 200;

/** Named after the folder, when there is just one. */
function zipName(files: OfferInfo["files"]): string {
  const tops = new Set(files.map((f) => (f.segments.length > 1 ? f.segments[0] : null)));
  const [only] = tops;
  return `${tops.size === 1 && only ? only : copy.done.zipName}.zip`;
}
