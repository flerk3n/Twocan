import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { completeWord, normalizeCode, parseCode } from "@twocan/crypto";
import { useId, useState } from "react";
import { SkyPage } from "@/components/sky-page";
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
    <SkyPage>
      {caps.tier === "unsupported" ? (
        <UnsupportedBrowser missing={caps.missing} />
      ) : target ? (
        <ReceiveFlow target={target} onDone={() => void navigate({ to: "/" })} />
      ) : (
        <CodeForm onSubmit={setTarget} />
      )}
    </SkyPage>
  );
}

/** Code entry with word suggestions; three typed letters are enough per word. */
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
    <Card className="p-7 sm:p-9">
      <h1 className="font-bold text-4xl leading-none tracking-[-0.02em]">{copy.receive.title}</h1>
      <p className="mt-3 text-muted-foreground">{copy.receive.lede}</p>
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
          aria-describedby={error ? `${id}-error` : undefined}
          className="h-14 w-full rounded-xl border border-input bg-muted px-4 font-mono text-lg placeholder:text-muted-foreground aria-[invalid=true]:border-danger"
        />
        {suggestions.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((w) => (
              <button
                key={w}
                type="button"
                className="h-9 cursor-pointer rounded-lg bg-accent px-3 font-mono text-sm hover:bg-cobalt-soft"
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
          <p id={`${id}-error`} className="text-danger text-sm" role="alert">
            {copy.receive.invalid}
          </p>
        )}
        <Button type="submit" size="xl" className="w-full" data-testid="code-submit">
          {copy.receive.submit}
        </Button>
      </form>
    </Card>
  );
}
