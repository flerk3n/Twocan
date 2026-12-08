import { describe, expect, it } from "vitest";
import { app } from "./app.ts";

const env = { ALLOWED_ORIGINS: "" };

describe("signal worker", () => {
  it("answers health checks", async () => {
    const res = await app.request("/healthz", {}, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, runtime: "cloudflare" });
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await app.request("/nope", {}, env);
    expect(res.status).toBe(404);
  });
});
