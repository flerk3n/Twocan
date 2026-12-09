import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { completeWord, normalizeCode, parseCode } from "@twocan/crypto";
import { KeyRound } from "lucide-react";
import { useId, useState } from "react";
import { ReceiveFlow } from "@/components/transfer/receive-flow";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { UnsupportedBrowser } from "@/components/unsupported-browser";
import { copy } from "@/copy";
import { browserCapabilities } from "@/lib/capabilities";
import type { ReceiveTarget } from "@/transfer/receive-controller";

export const Route = createFileRoute("/receive")({ component: ReceiveByCode });

function ReceiveByCode() {
  const [target, setTarget] = useState<ReceiveTarget | null>(null);
  const navigate = useNavigate();
  const caps = browserCapabilities();
  return (
    <section className="mx-auto max-w-xl px-5 pt-14 pb-24 sm:pt-20">
      {caps.tier === "unsupported" ? (
        <UnsupportedBrowser missing={caps.missing} />
      ) : target ? (
        <ReceiveFlow target={target} onDone={() => void navigate({ to: "/" })} />
      ) : (
        <CodeForm onSubmit={setTarget} />
      )}
    </section>
  );
}

/** Code entry with word suggestions; three typed letters are enough per word (D-067). */
function CodeForm({ onSubmit }: { onSubmit: (t: ReceiveTarget) => void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);
  const id = useId();
  const parts = value.toLowerCase().split(/[\s\-_.]+/);
  const last = parts.at(-1) ?? "";
  const suggestions = parts.length > 1 && last.length >= 2 ? completeWord(last, 4) : [];

  const submit = () => {
    const parsed = parseCode(value);
    if (!parsed) {
      setError(true);
      return;
    }
    onSubmit({ kind: "code", nameplate: parsed.nameplate, words: parsed.words });
  };

  return (
    <Card className="p-6">
      <div className="mb-5 grid size-12 place-items-center rounded-2xl bg-primary-soft text-primary ring-1 ring-primary/20">
        <KeyRound className="size-5" aria-hidden="true" />
      </div>
      <h1 className="font-semibold text-xl tracking-tight">{copy.receive.title}</h1>
      <p className="mt-1 text-muted-foreground text-sm">{copy.receive.lede}</p>
      <form
        className="mt-5 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor={id} className="sr-only">
          {copy.receive.title}
        </label>
        <input
          id={id}
          value={value}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={copy.receive.placeholder}
          aria-invalid={error}
          data-testid="code-input"
          onChange={(e) => {
            setValue(e.currentTarget.value);
            setError(false);
          }}
          className="h-12 w-full rounded-lg border bg-card px-4 font-mono text-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[invalid=true]:border-danger"
        />
        {suggestions.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((w) => (
              <button
                key={w}
                type="button"
                className="rounded-md border px-2 py-0.5 font-mono text-xs hover:bg-accent"
                onClick={() =>
                  setValue(
                    normalizeCode([...parts.slice(0, -1), w].join("-")) +
                      (parts.length < 4 ? "-" : ""),
                  )
                }
              >
                {w}
              </button>
            ))}
          </div>
        )}
        {error && (
          <p className="text-danger text-sm" role="alert">
            {copy.receive.invalid}
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" data-testid="code-submit">
          {copy.receive.submit}
        </Button>
      </form>
    </Card>
  );
}
