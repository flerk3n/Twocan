import { defineConfig, devices } from "@playwright/test";

// Override when another project already holds a port: Playwright would silently test that instead.
const WEB_PORT = Number(process.env.TWOCAN_E2E_WEB_PORT ?? 4173);
const SIGNAL_PORT = Number(process.env.TWOCAN_E2E_SIGNAL_PORT ?? 8788);
/** Runs at the same time need a build each: the signal address is part of it. */
const DIST = process.env.TWOCAN_E2E_DIST ?? "dist";
export const SIGNAL_URL = `ws://127.0.0.1:${SIGNAL_PORT}`;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  timeout: 60_000,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    // IPv4 loopback on purpose: a page loaded over ::1 makes Firefox find no local address for
    // WebRTC on machines without IPv6, and its ICE gathering fails.
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      // Self-host signal server by default; TWOCAN_E2E_SIGNAL=worker runs the hosted Worker
      // in local workerd instead (it reads TURN keys from apps/signal-worker/.dev.vars).
      command:
        process.env.TWOCAN_E2E_SIGNAL === "worker"
          ? `pnpm --filter @twocan/signal-worker exec wrangler dev --env e2e --port ${SIGNAL_PORT} --ip 127.0.0.1 --var ALLOWED_ORIGINS:http://127.0.0.1:${WEB_PORT}`
          : "pnpm --filter @twocan/signal exec tsx src/main.ts",
      url: `http://127.0.0.1:${SIGNAL_PORT}/healthz`,
      env: {
        PORT: String(SIGNAL_PORT),
        HOST: "127.0.0.1",
        // Every test comes from the same address.
        CREATES_PER_10_MIN: "1000",
        JOINS_PER_10_MIN: "1000",
        // Optional: real Cloudflare TURN for the relay tests (never set in CI).
        ...(process.env.CLOUDFLARE_TURN_KEY_ID && process.env.CLOUDFLARE_TURN_API_TOKEN
          ? {
              CLOUDFLARE_TURN_KEY_ID: process.env.CLOUDFLARE_TURN_KEY_ID,
              CLOUDFLARE_TURN_API_TOKEN: process.env.CLOUDFLARE_TURN_API_TOKEN,
            }
          : {}),
      },
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      // Production build + preview, so tests run under the real CSP and security headers.
      command: `pnpm --filter @twocan/web exec vite build --outDir ${DIST} && pnpm --filter @twocan/web exec vite preview --outDir ${DIST} --strictPort --host 127.0.0.1 --port ${WEB_PORT}`,
      url: `http://127.0.0.1:${WEB_PORT}`,
      env: { VITE_SIGNAL_URL: SIGNAL_URL },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
