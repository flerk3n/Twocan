import { isFinished, type SendFile } from "@twocan/engine";
import { Check, Copy, Share2, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { copy } from "@/copy";
import { useObservable, useTransferSnapshot } from "@/hooks/use-observable";
import { useTransferGuard } from "@/hooks/use-transfer-guard";
import { formatBytes, plural } from "@/lib/format";
import { type PickedFile, toSendFiles } from "@/storage/files";
import { Observable } from "@/transfer/observable";
import { SendController, type SendState, type Share } from "@/transfer/send-controller";
import { ConnectionBadge, SasCode, Status } from "./bits";
import { DetailsPanel } from "./details";
import { FileList, type FileRow } from "./file-list";
import { AddMoreButton, DropOverlay, DropZone, useFileDrop } from "./file-picker";
import { DonePanel, ErrorPanel, ProgressPanel, Reconnecting, RelayNotice } from "./panels";
import { QrCode } from "./qr-code";

type Entry = PickedFile & { key: string };
let nextKey = 0;

const rowsOf = (entries: readonly Entry[]): FileRow[] =>
  entries.map((e) => ({ key: e.key, name: e.path, size: e.file.size, mime: e.file.type }));

/** What the landing page's toucan should be doing about this transfer. */
export type SendMood = "idle" | "reach" | "holding" | "away" | "done";

/** The whole send side: pick files, share, verify, transfer, done. */
export function SendFlow({ onMood }: { onMood: (mood: SendMood) => void }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [controller, setController] = useState<SendController | null>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const state = useObservable(useMemo(() => controller?.state ?? idle, [controller]));
  const locked = state.kind === "active" || state.kind === "connecting";

  const add = useCallback(
    (files: PickedFile[]) => {
      if (locked) return;
      setEntries((prev) => [...prev, ...files.map((f) => ({ ...f, key: `f${nextKey++}` }))]);
    },
    [locked],
  );
  const dragging = useFileDrop(add, !locked);

  // Create the room as soon as there is a first file, so the link is ready at once.
  useEffect(() => {
    if (entries.length > 0 && !controller) {
      const c = new SendController((): SendFile[] => toSendFiles(entriesRef.current));
      setController(c);
      void c.start();
    }
  }, [entries.length, controller]);

  const reset = () => {
    controller?.cancel();
    setController(null);
    setEntries([]);
  };

  const remove = (key: string) => {
    const next = entries.filter((e) => e.key !== key);
    setEntries(next);
    if (next.length === 0) reset();
  };

  const session = state.kind === "active" ? state.session : null;
  const empty = entries.length === 0;
  useEffect(() => {
    if (!session) {
      onMood(dragging ? "reach" : empty ? "idle" : "holding");
      return;
    }
    const follow = () => {
      const { kind } = session.store.phase;
      onMood(kind === "transferring" ? "away" : kind === "completed" ? "done" : "holding");
    };
    follow();
    return session.store.subscribe(follow);
  }, [session, dragging, empty, onMood]);

  const rows = rowsOf(entries);
  const total = entries.reduce((n, e) => n + e.file.size, 0);

  return (
    <>
      <DropOverlay visible={dragging} />
      <Card data-testid="send-card" data-state={controller ? state.kind : "empty"}>
        {entries.length === 0 ? (
          <DropZone onFiles={add} />
        ) : (
          <div className="space-y-6 px-5 pt-9 pb-7 sm:px-8">
            <Body
              state={state}
              rows={rows}
              total={total}
              onAdd={add}
              onRemove={remove}
              onReset={reset}
              onCancel={() => controller?.cancel()}
            />
          </div>
        )}
      </Card>
    </>
  );
}

const idle = new Observable<SendState>({ kind: "creating" });

function Body({
  state,
  rows,
  total,
  onAdd,
  onRemove,
  onReset,
  onCancel,
}: {
  state: SendState;
  rows: FileRow[];
  total: number;
  onAdd: (f: PickedFile[]) => void;
  onRemove: (key: string) => void;
  onReset: () => void;
  onCancel: () => void;
}) {
  switch (state.kind) {
    case "error":
      return <ErrorPanel code={state.code} onRetry={onReset} />;
    case "active":
      return (
        <div className="space-y-5">
          <ActiveSend state={state} rows={rows} onReset={onReset} onCancel={onCancel} />
          <DetailsPanel diagnostics={state.diagnostics} />
        </div>
      );
    case "creating":
    case "waiting":
    case "verifying":
    case "connecting":
      return (
        <>
          <Selection
            rows={rows}
            total={total}
            onAdd={onAdd}
            onRemove={state.kind === "connecting" ? undefined : onRemove}
          />
          {state.kind === "creating" ? (
            <Status>{copy.share.preparing}</Status>
          ) : (
            <ShareCard state={state} share={state.share} onCancel={onReset} />
          )}
        </>
      );
  }
}

function Selection({
  rows,
  total,
  onAdd,
  onRemove,
}: {
  rows: FileRow[];
  total: number;
  onAdd: (f: PickedFile[]) => void;
  onRemove?: (key: string) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="font-semibold" data-testid="selection-total">
          {copy.files.total(plural(rows.length, "file", "files"), formatBytes(total))}
        </p>
        {onRemove && <AddMoreButton onFiles={onAdd} />}
      </div>
      <FileList rows={rows} onRemove={onRemove} />
    </div>
  );
}

function ShareCard({
  state,
  share,
  onCancel,
}: {
  state: Extract<SendState, { kind: "waiting" | "verifying" | "connecting" }>;
  share: Share;
  onCancel: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(share.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked: the field is still selectable.
    }
  };
  const expires = new Date(share.expiresAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  // The system share sheet, on phones and some desktops.
  const canShare =
    typeof navigator.share === "function" && navigator.canShare?.({ url: share.link }) !== false;

  return (
    <div className="animate-arrive space-y-5" data-testid="share">
      <div>
        <h2 className="font-bold text-2xl tracking-[-0.02em]">{copy.share.title}</h2>
        <input
          readOnly
          value={share.link}
          aria-label={copy.share.title}
          data-testid="share-link"
          onFocus={(e) => e.currentTarget.select()}
          className="mt-3 h-11 w-full rounded-xl border border-input bg-muted px-3.5 font-mono text-sm"
        />
        <div className="mt-2.5 flex gap-2.5">
          <Button size="lg" className="flex-1" onClick={copyLink} aria-live="polite">
            {copied ? <Check /> : <Copy />}
            {copied ? copy.share.copied : copy.share.copy}
          </Button>
          {canShare && (
            <Button
              variant="secondary"
              size="lg"
              onClick={() =>
                void navigator
                  .share({ text: copy.share.shareText, url: share.link })
                  .catch(() => {})
              }
            >
              <Share2 />
              {copy.share.shareSheet}
            </Button>
          )}
        </div>
      </div>
      <div className="flex items-center gap-5 border-t pt-5">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{copy.share.or}</p>
          <p
            className="mt-1.5 break-words font-mono font-semibold text-[1.35rem] leading-tight tracking-tight"
            data-testid="share-code"
          >
            {share.code}
          </p>
          <p className="mt-2 text-muted-foreground text-sm">
            {copy.share.codeHint} <span className="break-all">{location.host}/receive</span>
          </p>
        </div>
        <QrCode
          value={share.link}
          label={copy.share.scan}
          className="size-32 shrink-0 max-[420px]:size-24"
        />
      </div>

      {state.kind === "waiting" && state.wrongCodes > 0 && (
        <p className="rounded-xl bg-warning/10 px-4 py-3 text-sm" role="alert">
          {copy.share.wrongCode(state.wrongCodes)}
        </p>
      )}
      {state.kind === "waiting" && state.intruders > 0 && (
        <p className="flex items-center gap-2 rounded-xl bg-muted px-4 py-3 text-sm">
          <Users className="size-4" aria-hidden="true" />
          {copy.share.intruder}
        </p>
      )}
      {state.kind === "connecting" && <SasCode sas={state.sas} />}

      <div className="flex items-center justify-between gap-3 border-t pt-4">
        <Status>
          {state.kind === "waiting"
            ? copy.share.waiting
            : state.kind === "verifying"
              ? copy.share.verifying
              : copy.share.connecting}
        </Status>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {copy.share.cancel}
        </Button>
      </div>
      {state.kind === "waiting" && (
        <p className="text-muted-foreground text-sm">
          {copy.share.canStillEdit} {copy.share.expires(expires)}
        </p>
      )}
    </div>
  );
}

function ActiveSend({
  state,
  rows,
  onReset,
  onCancel,
}: {
  state: Extract<SendState, { kind: "active" }>;
  rows: FileRow[];
  onReset: () => void;
  onCancel: () => void;
}) {
  const snap = useTransferSnapshot(state.session.store);
  const phase = snap.phase;
  useTransferGuard(!isFinished(phase));
  const relayed = state.connection.startsWith("relay");

  if (phase.kind === "completed")
    return (
      <DonePanel
        store={state.session.store}
        rows={rows}
        side="sender"
        relayed={relayed}
        onAgain={onReset}
      />
    );
  if (phase.kind === "declined")
    return <ErrorPanel code="E_DECLINED" onRetry={onReset} retryLabel={copy.actions.home} />;
  if (phase.kind === "cancelled") return <ErrorPanel code="E_CANCELLED" onRetry={onReset} />;
  if (phase.kind === "failed")
    return (
      <div className="space-y-4">
        <ErrorPanel code={phase.code} onRetry={onReset} />
        {relayed && phase.code === "E_RELAY_TOO_LARGE" && (
          <RelayNotice relay={state.share.relay} blocked />
        )}
      </div>
    );

  return (
    <div className="space-y-4">
      <div className="flex min-h-6 items-center justify-between pr-6">
        <ConnectionBadge connection={state.connection} />
        {phase.kind === "transferring" && (
          <span className="text-base" title={copy.verify.title}>
            {state.sas.map((s) => s.emoji).join(" ")}
          </span>
        )}
      </div>
      {state.reconnecting && <Reconnecting />}
      {relayed && <RelayNotice relay={state.share.relay} />}
      {phase.kind === "offered" || phase.kind === "connecting" ? (
        <>
          <SasCode sas={state.sas} />
          {state.session.peerSink === "opfs" && (
            <p className="text-muted-foreground text-sm" data-testid="receiver-staged">
              {copy.share.receiverStaged}
            </p>
          )}
          <Status>{copy.share.waitingAccept}</Status>
        </>
      ) : (
        <ProgressPanel
          store={state.session.store}
          rows={rows}
          side="sender"
          relayed={relayed}
          reconnecting={state.reconnecting}
          onCancel={onCancel}
        />
      )}
    </div>
  );
}
