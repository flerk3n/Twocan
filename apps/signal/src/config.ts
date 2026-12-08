import { z } from "zod";

const list = z
  .string()
  .default("")
  .transform((s) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  );

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .default("false")
  .transform((v) => v === "true" || v === "1");

/** Environment for the self-hosted signal server, validated at boot (fails fast on typos). */
export const configSchema = z
  .object({
    /** 0 picks a free port (tests). */
    PORT: z.coerce.number().int().min(0).max(65535).default(8788),
    HOST: z.string().default("0.0.0.0"),
    /** Origins allowed to open WebSockets, e.g. `https://twocan.example`. Empty allows any (dev only). */
    ALLOWED_ORIGINS: list,
    /** Trust the left-most `X-Forwarded-For` entry. Enable only behind your own proxy. */
    TRUST_PROXY: bool,
    /** coturn `static-auth-secret`. Without it the server hands out STUN only. */
    TURN_SECRET: z.string().min(16).optional(),
    STUN_URLS: list,
    TURN_URLS: list,
    /** Serve `/metrics` (Prometheus text). Keep it on an internal network. */
    METRICS: bool,
  })
  .transform((c) => ({
    ...c,
    STUN_URLS: c.STUN_URLS.length > 0 ? c.STUN_URLS : ["stun:stun.cloudflare.com:3478"],
  }));

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  if (parsed.data.TURN_SECRET && parsed.data.TURN_URLS.length === 0) {
    throw new Error("Invalid configuration: TURN_URLS is required when TURN_SECRET is set");
  }
  return parsed.data;
}
