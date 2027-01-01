import { expect, test } from "./fixtures.ts";
import {
  acceptOffer,
  received,
  receivedSizes,
  sha256,
  share,
  tempFile,
  testFile,
  twoPeople,
} from "./transfer-helpers.ts";

/**
 * Forces both browsers onto the TURN relay, through real Cloudflare Realtime TURN. Runs only
 * when CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_API_TOKEN are set (never in CI), or with
 * TWOCAN_E2E_RELAY=1 when the signal server has its own keys, as the hosted Worker does:
 *   TWOCAN_E2E_SIGNAL=worker TWOCAN_E2E_RELAY=1 pnpm test:e2e relay
 */
const hasRelay = Boolean(process.env.CLOUDFLARE_TURN_KEY_ID || process.env.TWOCAN_E2E_RELAY);
const FORCE_RELAY = () => {
  const Original = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Original {
    constructor(config?: RTCConfiguration) {
      super({ ...config, iceTransportPolicy: "relay" });
    }
  };
};

test("a relayed transfer shows the relay notice and arrives intact", async ({ browser }) => {
  test.skip(!hasRelay, "needs Cloudflare TURN keys");
  const people = await twoPeople(browser);
  for (const p of [people.sender, people.receiver]) await p.context().addInitScript(FORCE_RELAY);
  const file = testFile("relayed.bin", 2 * 1024 * 1024, 9);
  const { link } = await share(people.sender, [file]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 45_000 });
  await expect(people.receiver.getByTestId("connection")).toHaveAttribute(
    "data-connection",
    /^relay-/,
  );
  await expect(people.receiver.getByTestId("relay-notice")).toContainText("5.00 GB");
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 60_000 });
  // More over the same relayed connection.
  const more = testFile("more.bin", 1024 * 1024, 3);
  const again = people.sender.getByTestId("still-there").getByTestId("file-input");
  await again.setInputFiles([more]);
  await people.sender.getByRole("button", { name: "Send 1 file" }).click();
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 60_000 });
  const got = await received(people.receiver);
  for (const f of [file, more])
    expect(got[f.name]).toEqual({ size: f.buffer.length, sha256: sha256(f.buffer) });
  await people.close();
});

/**
 * Relay throughput with one connection and with several, off by default. Uses relay quota:
 *   TWOCAN_BENCH_RELAY_MB=30 TWOCAN_E2E_SIGNAL=worker TWOCAN_E2E_RELAY=1 pnpm test:e2e relay
 */
const mb = Number(process.env.TWOCAN_BENCH_RELAY_MB ?? 0);

test.describe("relay throughput", () => {
  test.describe.configure({ mode: "serial" });
  // The single connection is slow, so it gets less to do.
  for (const [lanes, size] of [
    [1, mb / 3],
    [8, mb],
  ] as const) {
    test(`with ${lanes} side by side`, async ({ browser }) => {
      test.skip(!hasRelay || mb === 0, "set TWOCAN_BENCH_RELAY_MB to run");
      test.setTimeout(5 * 60_000);
      const people = await twoPeople(browser);
      for (const p of [people.sender, people.receiver])
        await p.context().addInitScript(FORCE_RELAY);
      await people.sender
        .context()
        .addInitScript(`localStorage.setItem("twocan-lanes", "${lanes}")`);
      const bytes = Math.round(size * 1e6);
      const { link } = await share(people.sender, [tempFile("bench.bin", bytes)]);
      await people.receiver.goto(link);
      await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 45_000 });
      await people.sender.getByTestId("details-toggle").click();
      await expect(people.sender.getByTestId("details-lanes")).toHaveText(String(lanes), {
        timeout: 25_000,
      });
      await acceptOffer(people.receiver);
      const t0 = Date.now();
      await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 4 * 60_000 });
      const secs = (Date.now() - t0) / 1000;
      console.log(
        `RELAY ${lanes} connection(s): ${(bytes / 1e6).toFixed(0)} MB in ${secs.toFixed(1)} s = ${(bytes / 1e6 / secs).toFixed(2)} MB/s`,
      );
      expect((await receivedSizes(people.receiver))["bench.bin"]).toBe(bytes);
      await people.close();
    });
  }
});
