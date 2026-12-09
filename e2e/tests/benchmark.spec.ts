import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { acceptOffer, OPFS_PICKERS, receivedSizes, share, tempFile } from "./transfer-helpers.ts";

/**
 * Throughput benchmark, off by default: TWOCAN_BENCH_MB=2048 pnpm test:e2e -- benchmark
 * Same machine, two browsers, direct connection. The receiver uses an on-disk profile, because
 * Playwright's ordinary contexts keep storage in memory.
 */
const mb = Number(process.env.TWOCAN_BENCH_MB ?? 0);

test("throughput", async ({ browser, baseURL }) => {
  test.skip(mb === 0, "set TWOCAN_BENCH_MB to run");
  test.setTimeout(30 * 60_000);
  const profile = mkdtempSync(join(tmpdir(), "twocan-bench-profile-"));
  const receiverCtx = await chromium.launchPersistentContext(profile, { baseURL });
  await receiverCtx.addInitScript(OPFS_PICKERS);
  const senderCtx = await browser.newContext();
  try {
    const sender = await senderCtx.newPage();
    const receiver = receiverCtx.pages()[0] ?? (await receiverCtx.newPage());
    const size = mb * 1024 * 1024;
    const { link } = await share(sender, [tempFile("bench.bin", size)]);
    await receiver.goto(link);
    await acceptOffer(receiver);
    const t0 = Date.now();
    await expect(receiver.getByTestId("done")).toBeVisible({ timeout: 30 * 60_000 });
    const secs = (Date.now() - t0) / 1000;
    const heap = await receiver.evaluate(
      () => (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0,
    );
    console.log(
      `BENCH ${mb} MiB in ${secs.toFixed(1)} s = ${(size / 1e6 / secs).toFixed(1)} MB/s; receiver JS heap ${(heap / 1e6).toFixed(0)} MB`,
    );
    await expect(receiver.getByTestId("done")).toHaveAttribute("data-failed", "0");
    expect((await receivedSizes(receiver))["bench.bin"]).toBe(size);
  } finally {
    await senderCtx.close();
    await receiverCtx.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
