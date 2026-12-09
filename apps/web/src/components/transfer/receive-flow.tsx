import { isFinished } from "@twocan/engine";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { copy } from "@/copy";
import { useObservable, useTransferSnapshot } from "@/hooks/use-observable";
import { useTransferGuard } from "@/hooks/use-transfer-guard";
import { formatBytes, plural } from "@/lib/format";
import {
  ReceiveController,
  type ReceiveState,
  type ReceiveTarget,
} from "@/transfer/receive-controller";
import { ConnectionBadge, SasCode, Status } from "./bits";
import { FileList, type FileRow } from "./file-list";
import { DonePanel, ErrorPanel, ProgressPanel, RelayNotice } from "./panels";

/** The whole receive side, from a link or a code (docs/PRODUCT.md §4). */
export function ReceiveFlow({ target, onDone }: { target: ReceiveTarget; onDone: () => void }) {
  const controller = useMemo(() => new ReceiveController(target), [target]);
  useEffect(() => {
    // Deferred so React StrictMode's mount-unmount-mount in dev never joins twice.
    const t = setTimeout(() => void controller.start(), 0);
    return () => {
      clearTimeout(t);
      controller.cancel();
    };
  }, [controller]);
  const state = useObservable(controller.state);

  return (
    <Card className="p-6" data-testid="receive-card" data-state={state.kind}>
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
      return <Connected state={state} controller={controller} onDone={onDone} />;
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
    return <DonePanel store={state.session.store} rows={rows} side="receiver" onAgain={onDone} />;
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
      <div className="flex items-center justify-between">
        <ConnectionBadge connection={state.connection} />
        <span className="font-mono text-[11px] text-muted-foreground">
          {state.sas.map((s) => s.emoji).join(" ")}
        </span>
      </div>
      {relayed && <RelayNotice relay={state.relay} blocked={blocked !== null} />}
      {state.kind === "active" ? (
        <ProgressPanel
          store={state.session.store}
          rows={rows}
          side="receiver"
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
    <div className="space-y-4" data-testid="offer">
      <div>
        <h2 className="font-semibold text-xl tracking-tight">{copy.offer.title}</h2>
        <p className="mt-1 text-muted-foreground text-sm" data-testid="offer-total">
          {copy.files.total(
            plural(state.offer.totalFiles, "file", "files"),
            formatBytes(state.offer.totalBytes),
          )}
        </p>
      </div>
      <FileList rows={rows} />
      <SasCode sas={state.sas} />
      <p className="text-muted-foreground text-sm">{copy.offer.from}</p>
      {blocked === "E_UNSUPPORTED_BROWSER" && (
        <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm">{copy.offer.phoneLater}</p>
      )}
      {state.kind === "choosing" ? (
        <Status>{copy.offer.choosing}</Status>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              size="lg"
              className="flex-1"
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
              {copy.offer.accept}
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
          <p className="text-center text-muted-foreground text-xs">{copy.offer.savePrompt}</p>
        </div>
      )}
    </div>
  );
}
