import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

for (const to of ["firefox", "webkit"] as const) {
  test(`${to} saves a folder as a ZIP, and takes more files after it`, async ({ baseURL }) => {
    test.setTimeout(120_000);
    const problems: string[] = [];
    const sender = await pageIn("chromium", baseURL as string, problems);
    const receiver = await pageIn(to, baseURL as string, problems);
    try {
      const folder = join(mkdtempSync(join(tmpdir(), "twocan-e2e-")), "Trip");
      mkdirSync(join(folder, "day 1"), { recursive: true });
      const photo = testFile("photo.raw", 3_000_000, 4).buffer;
      writeFileSync(join(folder, "day 1", "photo.raw"), photo);
      writeFileSync(join(folder, "notes.txt"), "hello");
      await sender.page.goto("/");
      await sender.page.getByTestId("folder-input").first().setInputFiles(folder);
      const link = sender.page.getByTestId("share-link");
      await expect(link).toHaveValue(/\/r#1\./, { timeout: 15_000 });
      await receiver.page.goto(await link.inputValue());
      await receiver.page.getByRole("button", { name: /^Accept/ }).click({ timeout: 45_000 });
      const save = receiver.page.getByRole("button", { name: "Save as a ZIP file" });
      await expect(save).toBeVisible({ timeout: 60_000 });
      const [zip] = await Promise.all([receiver.page.waitForEvent("download"), save.click()]);
      expect(zip.suggestedFilename()).toBe("Trip.zip");
      const script = `
import hashlib, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for n in sorted(z.namelist()): print(n, hashlib.sha256(z.read(n)).hexdigest())`;
      expect(execFileSync("python3", ["-c", script, await zip.path()]).toString()).toBe(
        `Trip/day 1/photo.raw ${sha256(photo)}\nTrip/notes.txt ${sha256(Buffer.from("hello"))}\n`,
      );

      const more = testFile("more.bin", 50_000, 9);
      await sender.page.getByTestId("still-there").getByTestId("file-input").setInputFiles([more]);
      await sender.page.getByRole("button", { name: "Send 1 file" }).click();
      await receiver.page.getByRole("button", { name: /^Accept/ }).click({ timeout: 30_000 });
      const got = await download(receiver.page, () =>
        receiver.page.getByRole("button", { name: "Save more.bin" }).click(),
      );
      expect(got.sha256).toBe(sha256(more.buffer));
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
