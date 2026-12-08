import { describe, expect, it } from "vitest";
import { app } from "./app.ts";

describe("signal (node)", () => {
  it("answers health checks", async () => {
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, runtime: "node" });
  });
});
