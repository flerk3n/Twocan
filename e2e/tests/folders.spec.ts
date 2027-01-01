import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { acceptOffer, received, sha256, testFile, twoPeople } from "./transfer-helpers.ts";

const TREE: Record<string, Buffer> = {
  "notes.txt": testFile("notes.txt", 1200, 1).buffer,
  "day 1/beach.jpg": testFile("beach.jpg", 400_000, 2).buffer,
  "day 1/empty.txt": Buffer.alloc(0),
  "day 2/más/café.bin": testFile("c", 70_000, 3).buffer,
};

/** Writes `files` into a new folder called `name` and returns its path. */
function folderOnDisk(name: string, files = TREE): string {
  const root = join(mkdtempSync(join(tmpdir(), "twocan-e2e-")), name);
  mkdirSync(root);
  for (const [path, data] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
  }
  return root;
}

const expected = (folder: string, files = TREE) =>
  Object.fromEntries(
    Object.entries(files).map(([path, data]) => [
      `${folder}/${path}`,
      { size: data.length, sha256: sha256(data) },
    ]),
  );

const normalized = (got: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(got).map(([k, v]) => [k.normalize("NFC"), v]));

async function linkOf(page: Page): Promise<string> {
  await expect(page.getByTestId("share-link")).toHaveValue(/\/r#1\./, { timeout: 15_000 });
  return page.getByTestId("share-link").inputValue();
}

/** A real drop of files and folders from the desktop, which scripts on the page cannot fake. */
async function drop(page: Page, paths: string[]) {
  await expect(page.getByTestId("send-card")).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"] as const)
    await cdp.send("Input.dispatchDragEvent", { type, x: 200, y: 200, data });
}

test("sends a folder and keeps its structure", async ({ browser }) => {
  const people = await twoPeople(browser);
  const folder = folderOnDisk("Trip", { ...TREE, "day 1/.DS_Store": Buffer.from("x") });
  await people.sender.goto("/");
  await people.sender.getByTestId("folder-input").first().setInputFiles(folder);
  await expect(people.sender.getByTestId("selection-total")).toContainText("4 files");
  const row = people.sender.getByTestId("folder");
  await expect(row).toContainText("Trip");
  await row.getByRole("button", { expanded: false }).click();
  await expect(row).toContainText("day 1/beach.jpg");

  await people.receiver.goto(await linkOf(people.sender));
  await expect(people.receiver.getByTestId("offer").getByTestId("folder")).toContainText("Trip", {
    timeout: 30_000,
  });
  await acceptOffer(people.receiver);
  for (const p of [people.receiver, people.sender])
    await expect(p.getByTestId("done")).toHaveAttribute("data-failed", "0", { timeout: 30_000 });
  expect(normalized(await received(people.receiver))).toEqual(expected("Trip"));
  await people.close();
});

test("takes dropped folders, and keeps two of the same name apart", async ({ browser }) => {
  const people = await twoPeople(browser);
  await people.sender.goto("/");
  await drop(people.sender, [folderOnDisk("Empty", {})]);
  await expect(people.sender.getByTestId("pick-notice")).toContainText("no files in that folder");

  const other = { "notes.txt": Buffer.from("other") };
  const loose = join(folderOnDisk("x", { "loose.txt": Buffer.from("loose") }), "loose.txt");
  await drop(people.sender, [folderOnDisk("Trip"), loose]);
  const link = await linkOf(people.sender);
  await expect(people.sender.getByTestId("pick-notice")).toHaveCount(0);
  await drop(people.sender, [folderOnDisk("Trip", other)]);
  await expect(people.sender.getByTestId("selection-total")).toContainText("6 files");
  // A folder goes as one.
  await drop(people.sender, [folderOnDisk("Mistake")]);
  await expect(people.sender.getByTestId("selection-total")).toContainText("10 files");
  await people.sender.getByRole("button", { name: "Remove Mistake" }).click();
  await expect(people.sender.getByTestId("selection-total")).toContainText("6 files");

  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 30_000 });
  expect(normalized(await received(people.receiver))).toEqual({
    ...expected("Trip"),
    ...expected("Trip (1)", other),
    "loose.txt": { size: 5, sha256: sha256(Buffer.from("loose")) },
  });
  await people.close();
});

test("never replaces what is already in the chosen folder", async ({ browser }) => {
  const people = await twoPeople(browser);
  await people.receiver.goto("/receive");
  await people.receiver.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("received", { create: true });
    const trip = await dir.getDirectoryHandle("Trip", { create: true });
    const writable = await (
      await trip.getFileHandle("notes.txt", { create: true })
    ).createWritable();
    await writable.write("mine");
    await writable.close();
  });
  await people.sender.goto("/");
  await people.sender.getByTestId("folder-input").first().setInputFiles(folderOnDisk("Trip"));
  await people.receiver.goto(await linkOf(people.sender));
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 30_000 });
  expect(normalized(await received(people.receiver))).toEqual({
    "Trip/notes.txt": { size: 4, sha256: sha256(Buffer.from("mine")) },
    ...expected("Trip (1)"),
  });
  await people.close();
});

test("gives browsers without a save dialog the folder as a ZIP", async ({ browser }) => {
  const people = await twoPeople(browser, { receiverStaged: true });
  await people.sender.goto("/");
  await people.sender.getByTestId("folder-input").first().setInputFiles(folderOnDisk("Trip"));
  await people.receiver.goto(await linkOf(people.sender));
  await acceptOffer(people.receiver);
  const save = people.receiver.getByRole("button", { name: "Save as a ZIP file" });
  await expect(save).toBeVisible({ timeout: 30_000 });
  const [download] = await Promise.all([people.receiver.waitForEvent("download"), save.click()]);
  expect(download.suggestedFilename()).toBe("Trip.zip");
  const out = mkdtempSync(join(tmpdir(), "twocan-e2e-"));
  const script = `
import hashlib, json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
print(json.dumps({i.filename: {"size": i.file_size, "sha256": hashlib.sha256(z.read(i)).hexdigest()}
  for i in z.infolist()}))`;
  await download.saveAs(join(out, "t.zip"));
  const listed = execFileSync("python3", ["-c", script, join(out, "t.zip")]).toString();
  expect(normalized(JSON.parse(listed))).toEqual(expected("Trip"));
  await people.close();
});

test("handles a folder with very many small files", async ({ browser }) => {
  test.setTimeout(120_000);
  const people = await twoPeople(browser);
  const many = Object.fromEntries(
    Array.from({ length: 2000 }, (_, i) => [`${i % 40}/f${i}.txt`, Buffer.from(`file ${i}`)]),
  );
  await people.sender.goto("/");
  await people.sender.getByTestId("folder-input").first().setInputFiles(folderOnDisk("Many", many));
  await people.receiver.goto(await linkOf(people.sender));
  await acceptOffer(people.receiver);
  for (const p of [people.receiver, people.sender])
    await expect(p.getByTestId("done")).toHaveAttribute("data-failed", "0", { timeout: 90_000 });
  expect(Object.keys(await received(people.receiver))).toHaveLength(2000);
  await people.close();
});
