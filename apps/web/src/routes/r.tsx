import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { parseLinkFragment } from "@twocan/crypto";
import { useState } from "react";
import { ErrorPanel } from "@/components/transfer/panels";
import { ReceiveFlow } from "@/components/transfer/receive-flow";
import { Card } from "@/components/ui/card";
import { UnsupportedBrowser } from "@/components/unsupported-browser";
import { copy } from "@/copy";
import { browserCapabilities } from "@/lib/capabilities";
import type { ReceiveTarget } from "@/transfer/receive-controller";

export const Route = createFileRoute("/r")({ component: ReceiveByLink });

/**
 * Reads the room and secret from the fragment once, then removes them from the address bar so
 * they do not linger in history or screenshots (D-021).
 */
function readFragment(): ReceiveTarget | null {
  const parts = parseLinkFragment(location.hash);
  if (location.hash) history.replaceState(history.state, "", location.pathname);
  return parts ? { kind: "link", roomId: parts.roomId, secret: parts.secret } : null;
}

function ReceiveByLink() {
  const [target] = useState(readFragment);
  const navigate = useNavigate();
  const caps = browserCapabilities();
  const home = () => void navigate({ to: "/" });

  return (
    <section className="mx-auto max-w-xl px-5 pt-14 pb-24 sm:pt-20">
      {caps.tier === "unsupported" ? (
        <UnsupportedBrowser missing={caps.missing} />
      ) : target ? (
        <ReceiveFlow target={target} onDone={home} />
      ) : (
        <Card className="p-6">
          <ErrorPanel code="E_ROOM_NOT_FOUND" onRetry={home} />
          <p className="mt-3 text-center text-muted-foreground text-xs">{copy.receive.noLink}</p>
        </Card>
      )}
    </section>
  );
}
