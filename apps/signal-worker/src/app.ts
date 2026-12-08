import { PROTOCOL_VERSION } from "@twocan/protocol";
import { Hono } from "hono";

export type Env = {
  ALLOWED_ORIGINS: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
};

export const app = new Hono<{ Bindings: Env }>();

app.get("/healthz", (c) =>
  c.json({ ok: true, service: "signal", runtime: "cloudflare", protocol: PROTOCOL_VERSION }),
);

app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));
