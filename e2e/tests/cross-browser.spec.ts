import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BrowserContext,
  type BrowserType,
  chromium,
  firefox,
  type LaunchOptions,
  type Page,
  webkit,
} from "@playwright/test";
import { firefoxLaunchOptions } from "./firefox-launch.ts";
import { expect, test } from "./fixtures.ts";
import {
  checkDetails,
  download,
  OPFS_PICKERS,
  sha256,
  share,
  testFile,
} from "./transfer-helpers.ts";

/**
 * Real engines on both ends: Chromium, Firefox and WebKit (Safari's engine). Each pair sends a
 * file and checks it arrives intact. WebKit here is Playwright's build, close to but not exactly
 * Safari; iPhone and iPad still need a real-device check.
 */

type Engine = "chromium" | "firefox" | "webkit";
const ENGINES: Record<Engine, BrowserType> = { chromium, firefox, webkit };
const PAIRS: [sender: Engine, receiver: Engine][] = [
  ["chromium", "firefox"],
  ["chromium", "webkit"],
  ["firefox", "chromium"],
  ["webkit", "firefox"],
];

/**
 * Separate browsers cannot always resolve each other's hidden (mDNS) local addresses, for example
 * on Linux CI, so Chromium and Firefox show real ones. WebKit still hides its own; the others then
 * learn its address from its connectivity checks.
 */
const LAUNCH: Record<Engine, () => LaunchOptions> = {
  chromium: () => ({ args: ["--disable-features=WebRtcHideLocalIpsWithMdns"] }),
  firefox: () => ({
    ...firefoxLaunchOptions(),
    firefoxUserPrefs: { "media.peerconnection.ice.obfuscate_host_addresses": false },
  }),
  webkit: () => ({}),
};

/**
 * A normal browser window, with a profile on disk. WebKit's throwaway sessions behave like
 * Safari's private windows and give pages no file storage, so they cannot receive.
 */
async function pageIn(
  engine: Engine,
  baseURL: string,
  problems: string[],
  { privateWindow = false } = {},
): Promise<{ ctx: BrowserContext; page: Page; profile?: string }> {
  const type = ENGINES[engine];
  const launch = LAUNCH[engine]();
  const context = { baseURL, acceptDownloads: true };
  const profile = privateWindow ? undefined : mkdtempSync(join(tmpdir(), `twocan-e2e-${engine}-`));
  const ctx = profile
    ? await type.launchPersistentContext(profile, { ...launch, ...context })
    : await (await type.launch(launch)).newContext(context);
  if (engine === "chromium") await ctx.addInitScript(OPFS_PICKERS);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.on("pageerror", (e) => problems.push(`${engine} pageerror: ${e.message}`));
  return { ctx, page, profile };
}

async function close(...windows: { ctx: BrowserContext; profile?: string }[]): Promise<void> {
  for (const { ctx, profile } of windows) {
    const browser = ctx.browser();
    await ctx.close();
    await browser?.close();
    if (profile) rmSync(profile, { recursive: true, force: true });
  }
}

for (const [from, to] of PAIRS) {
  test(`${from} sends to ${to}`, async ({ baseURL }) => {
    test.setTimeout(120_000);
    const problems: string[] = [];
    const sender = await pageIn(from, baseURL as string, problems);
    const receiver = await pageIn(to, baseURL as string, problems);
    try {
      const file = testFile(`from-${from}.bin`, 2 * 1024 * 1024 + 3, 7);
      const { link } = await share(sender.page, [file]);
      await receiver.page.goto(link);
      await expect(receiver.page.getByTestId("offer")).toBeVisible({ timeout: 45_000 });
      const emoji = await receiver.page.getByTestId("sas").locator("ul").getAttribute("aria-label");
      expect(await sender.page.getByTestId("sas").locator("ul").getAttribute("aria-label")).toBe(
        emoji,
      );
      await receiver.page.getByRole("button", { name: /^Accept/ }).click();
      await expect(receiver.page.getByTestId("done")).toBeVisible({ timeout: 60_000 });
      await expect(sender.page.getByTestId("done")).toBeVisible({ timeout: 30_000 });
      await checkDetails(sender.page, "sender");
      await checkDetails(receiver.page, "receiver");

      if (to === "chromium") {
        // Chromium saved straight to disk (the OPFS-backed picker stand-in).
        const size = await receiver.page.evaluate(async (name) => {
          const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("received");
          return (await (await dir.getFileHandle(name)).getFile()).size;
        }, file.name);
        expect(size).toBe(file.buffer.length);
      } else {
        const got = await download(receiver.page, () =>
          receiver.page.getByRole("button", { name: new RegExp(`^Save ${file.name}`) }).click(),
        );
        expect(got).toEqual({
          name: file.name,
          size: file.buffer.length,
          sha256: sha256(file.buffer),
        });
      }
      expect(problems, problems.join("\n")).toEqual([]);
    } finally {
      await close(sender, receiver);
    }
  });
}

test("a private WebKit window says it cannot receive", async ({ baseURL }) => {
  test.setTimeout(90_000);
  const problems: string[] = [];
  const sender = await pageIn("chromium", baseURL as string, problems);
  const receiver = await pageIn("webkit", baseURL as string, problems, { privateWindow: true });
  try {
    const { link } = await share(sender.page, [testFile("private.bin", 1024, 3)]);
    await receiver.page.goto(link);
    await expect(receiver.page.getByTestId("offer")).toBeVisible({ timeout: 45_000 });
    await receiver.page.getByRole("button", { name: /^Accept/ }).click();
    await expect(receiver.page.getByText("Private windows can block the storage")).toBeVisible();
    expect(problems, problems.join("\n")).toEqual([]);
  } finally {
    await close(sender, receiver);
  }
});
