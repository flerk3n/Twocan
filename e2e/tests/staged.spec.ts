import { expect, test } from "./fixtures.ts";
import {
  acceptOffer,
  download,
  received,
  sha256,
  share,
  testFile,
  twoPeople,
} from "./transfer-helpers.ts";

/**
 * Receiving without the save dialog: files are kept in browser storage, then saved as downloads.
 * Runs in Chromium with the pickers hidden; real Firefox and WebKit are in cross-browser.spec.ts.
 */

test("receives one file into browser storage and saves it as a download", async ({ browser }) => {
  const people = await twoPeople(browser, { receiverStaged: true });
  const file = testFile("photo.raw", 3 * 1024 * 1024 + 9, 5);
  const { link } = await share(people.sender, [file]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("staged-note")).toBeVisible({ timeout: 30_000 });
  await expect(people.sender.getByTestId("receiver-staged")).toBeVisible();
  await expect(people.receiver.getByTestId("brave-tip")).toHaveCount(0);
  await people.receiver.getByRole("button", { name: "Accept and receive" }).click();
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 30_000 });
  await expect(people.sender.getByTestId("done")).toBeVisible({ timeout: 30_000 });

  const got = await download(people.receiver, () =>
    people.receiver.getByRole("button", { name: /^Save photo\.raw/ }).click(),
  );
  expect(got).toEqual({ name: "photo.raw", size: file.buffer.length, sha256: sha256(file.buffer) });
  // Nothing went to the "save dialog" folder.
  expect(await received(people.receiver)).toEqual({});
  await people.close();
});

test("saves several files one by one", async ({ browser }) => {
  const people = await twoPeople(browser, { receiverStaged: true });
  const files = [
    testFile("a.bin", 100_000, 1),
    testFile("empty.txt", 0, 2),
    testFile("c.bin", 70_000, 3),
  ];
  const { link } = await share(people.sender, files);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("staged-save")).toBeVisible({ timeout: 30_000 });
  const buttons = people.receiver
    .getByTestId("staged-save")
    .getByRole("button", { name: "Save", exact: true });
  for (const [i, f] of files.entries()) {
    const got = await download(people.receiver, () => buttons.nth(0).click());
    expect(got, f.name).toEqual({ name: f.name, size: f.buffer.length, sha256: sha256(f.buffer) });
    await expect(buttons).toHaveCount(files.length - i - 1);
  }
  await people.close();
});

test("refuses an offer that does not fit in browser storage", async ({ browser }) => {
  const people = await twoPeople(browser, { receiverStaged: true });
  await people.receiver.context().addInitScript(() => {
    Object.defineProperty(navigator.storage, "estimate", {
      value: async () => ({ quota: 1_000_000, usage: 0 }),
    });
    Object.defineProperty(navigator.storage, "persist", { value: async () => false });
  });
  const { link } = await share(people.sender, [testFile("big.bin", 2_000_000)]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("staged-note")).toContainText("may not fit", {
    timeout: 30_000,
  });
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("error")).toHaveAttribute(
    "data-code",
    "E_QUOTA_TOO_SMALL",
    { timeout: 15_000 },
  );
  await expect(people.sender.getByTestId("error")).toHaveAttribute(
    "data-code",
    "E_QUOTA_TOO_SMALL",
    { timeout: 15_000 },
  );
  await people.close();
});

test("shows Brave users how to turn on direct saving", async ({ browser }) => {
  const people = await twoPeople(browser, { receiverStaged: true });
  await people.receiver.context().addInitScript(() => {
    Object.defineProperty(navigator, "brave", { value: { isBrave: async () => true } });
  });
  const { link } = await share(people.sender, [testFile("x.bin", 1000)]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("brave-tip")).toContainText("brave://flags", {
    timeout: 30_000,
  });
  await people.close();
});
