import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

/**
 * Replaces the native save dialogs with OPFS handles, so the real File System Access
 * write path runs without a human. Files land in OPFS under `received/`.
 */
export const OPFS_PICKERS = () => {
  const dir = async () =>
    (await navigator.storage.getDirectory()).getDirectoryHandle("received", { create: true });
  Object.assign(window, {
    showDirectoryPicker: async () => dir(),
    showSaveFilePicker: async (opts?: { suggestedName?: string }) =>
      (await dir()).getFileHandle(opts?.suggestedName ?? "download", { create: true }),
  });
};

/** Hides the save pickers, as Firefox, Safari, default Brave and phones do: staged receiving. */
export const NO_PICKERS = () => {
  for (const name of ["showSaveFilePicker", "showDirectoryPicker"]) {
    Object.defineProperty(window, name, { value: undefined, configurable: true });
  }
};

export type TestFile = { name: string; mimeType: string; buffer: Buffer };

export function testFile(name: string, size: number, seed = 1): TestFile {
  const buffer = Buffer.alloc(size);
  let x = seed * 2654435761;
  for (let i = 0; i < size; i++) {
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    buffer[i] = x & 0xff;
  }
  return { name, mimeType: "application/octet-stream", buffer };
}

export const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * Opens isolated browser contexts (separate storage, like two computers). Each page fails the
 * test on uncaught errors and on any CSP or Trusted Types violation.
 */
export async function twoPeople(browser: Browser, options: { receiverStaged?: boolean } = {}) {
  const contexts: BrowserContext[] = [];
  const problems: string[] = [];
  const open = async (options: { staged?: boolean } = {}) => {
    const ctx = await browser.newContext();
    contexts.push(ctx);
    await ctx.addInitScript(options.staged ? NO_PICKERS : OPFS_PICKERS);
    await ctx.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`);
      });
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error" && /CSP|Trusted/i.test(m.text())) problems.push(m.text());
    });
    return page;
  };
  const sender = await open();
  const receiver = await open({ staged: options.receiverStaged });
  return {
    sender,
    receiver,
    open,
    close: async () => {
      await Promise.all(contexts.map((c) => c.close()));
      expect(problems, problems.join("\n")).toEqual([]);
    },
  };
}

/** Large files go through disk: Playwright limits in-memory uploads to 50 MB. */
export function tempFile(name: string, size: number): string {
  const path = join(mkdtempSync(join(tmpdir(), "twocan-e2e-")), name);
  const chunk = testFile(name, Math.min(size, 8 * 1024 * 1024)).buffer;
  writeFileSync(path, Buffer.alloc(0));
  for (let written = 0; written < size; written += chunk.length) {
    writeFileSync(path, chunk.subarray(0, Math.min(chunk.length, size - written)), { flag: "a" });
  }
  return path;
}

/** Picks files on the home page and returns the share link and code. */
export async function share(sender: Page, files: TestFile[] | string[]) {
  await sender.goto("/");
  await sender.getByTestId("file-input").first().setInputFiles(files);
  const link = sender.getByTestId("share-link");
  await expect(link).toHaveValue(/\/r#1\./, { timeout: 15_000 });
  return {
    link: await link.inputValue(),
    code: (await sender.getByTestId("share-code").textContent()) ?? "",
  };
}

/** Reads back everything the receiver saved in OPFS: name → { size, sha256 }. */
export async function received(
  page: Page,
): Promise<Record<string, { size: number; sha256: string }>> {
  return page.evaluate(async () => {
    const out: Record<string, { size: number; sha256: string }> = {};
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("received", {
      create: true,
    });
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [name, handle] of dir.entries()) {
        const path = prefix + name;
        if (handle.kind === "directory") {
          await walk(handle, `${path}/`);
          continue;
        }
        const file = await (handle as FileSystemFileHandle).getFile();
        const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
        out[path] = {
          size: file.size,
          sha256: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join(""),
        };
      }
    };
    await walk(root, "");
    return out;
  });
}

export async function acceptOffer(receiver: Page) {
  await expect(receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  await receiver.getByRole("button", { name: /Accept/ }).click();
}

/** Sizes only, for files too large to hash in a test page. */
export async function receivedSizes(page: Page): Promise<Record<string, number>> {
  return page.evaluate(async () => {
    const out: Record<string, number> = {};
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("received", {
      create: true,
    });
    for await (const [name, handle] of root.entries()) {
      if (handle.kind === "file")
        out[name] = (await (handle as FileSystemFileHandle).getFile()).size;
    }
    return out;
  });
}

/** Opens the connection details readout and checks it has real numbers. */
export async function checkDetails(page: Page, role: "sender" | "receiver") {
  await page.getByTestId("details-toggle").click();
  await expect(page.getByTestId("details-connection")).toHaveText("Direct");
  await expect(page.getByTestId("details-nat")).not.toBeEmpty();
  await expect(
    page.getByTestId(role === "sender" ? "details-waiting" : "details-queued"),
  ).toBeVisible();
  // The report never carries the file name or an IP address.
  const report = await page.evaluate(() => {
    // Read the same text the copy button writes, without needing clipboard permission.
    return document.querySelector('[data-testid="details-body"]')?.textContent ?? "";
  });
  expect(report).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
}

/** Clicks a save button and returns the downloaded file's name, size and SHA-256. */
export async function download(page: Page, click: () => Promise<void>) {
  const [dl] = await Promise.all([page.waitForEvent("download"), click()]);
  const path = await dl.path();
  const buffer = readFileSync(path);
  return { name: dl.suggestedFilename(), size: buffer.length, sha256: sha256(buffer) };
}
