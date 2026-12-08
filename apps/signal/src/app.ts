import { PROTOCOL_VERSION } from "@twocan/protocol";
import { Hono } from "hono";

export type AppOptions = {
  metrics?: () => string;
  ready?: () => boolean;
};

/** HTTP routes. WebSockets are upgraded in `server.ts` before Hono sees the request. */
export function createApp(options: AppOptions = {}): Hono {
  const app = new Hono();
  app.get("/healthz", (c) =>
    c.json({ ok: true, service: "signal", runtime: "node", protocol: PROTOCOL_VERSION }),
  );
  app.get("/readyz", (c) =>
    (options.ready?.() ?? true) ? c.json({ ok: true }) : c.json({ ok: false }, 503),
  );
  if (options.metrics) {
    const render = options.metrics;
    app.get("/metrics", (c) =>
      c.text(render(), 200, { "content-type": "text/plain; version=0.0.4" }),
    );
  }
  app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));
  return app;
}

/** Kept for the existing health test. */
export const app = createApp();
