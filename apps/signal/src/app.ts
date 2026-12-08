import { PROTOCOL_VERSION } from "@twocan/protocol";
import { Hono } from "hono";

export const app = new Hono();

app.get("/healthz", (c) =>
  c.json({ ok: true, service: "signal", runtime: "node", protocol: PROTOCOL_VERSION }),
);

app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));
