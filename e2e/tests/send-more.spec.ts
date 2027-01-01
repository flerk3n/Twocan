import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import {
  acceptOffer,
  download,
  received,
  sha256,
  share,
  type TestFile,
  testFile,
  twoPeople,
} from "./transfer-helpers.ts";

const seen = (...files: TestFile[]) =>
  Object.fromEntries(
    files.map((f) => [f.name, { size: f.buffer.length, sha256: sha256(f.buffer) }]),
  );

/** Picks files for the person who is still connected, and sends them. */
async function sendMore(sender: Page, files: TestFile[]) {
  await expect(sender.getByTestId("still-there")).toBeVisible({ timeout: 30_000 });
  await sender.getByTestId("still-there").getByTestId("file-input").setInputFiles(files);
  await sender
    .getByTestId("send-more")
    .getByRole("button", { name: /^Send \d/ })
    .click();
}

test("sends more to the same person without a new link", async ({ browser }) => {
  const people = await twoPeople(browser);
  const first = testFile("first.bin", 3_000_000, 1);
  const { link } = await share(people.sender, [first]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("may-follow")).toBeVisible({ timeout: 30_000 });

  // Same name as before: it must not replace the first one.
  const again = testFile("first.bin", 50_000, 2);
  const second = testFile("second.bin", 2_000_000, 3);
  await sendMore(people.sender, [again, second]);
  await expect(people.receiver.getByTestId("offer")).toContainText("More files for you");
  await expect(people.receiver).toHaveTitle("New files for you");
  await expect(people.receiver.getByTestId("offer-total")).toContainText("2 files");
  await acceptOffer(people.receiver);

  const third = testFile("third.bin", 10, 4);
  const fourth = testFile("fourth.bin", 20, 5);
  await sendMore(people.sender, [third, fourth]);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toContainText("2 files", { timeout: 30_000 });
  await expect(people.receiver.getByTestId("done")).toHaveAttribute("data-failed", "0");
  await expect(people.sender.getByTestId("still-there")).toBeVisible();
  expect(await received(people.receiver)).toEqual({
    ...seen(first, second, third, fourth),
    "first (1).bin": seen(again)["first.bin"],
  });
  await people.close();
});

test("keeps files that were not saved yet when more arrive", async ({ browser }) => {
  const people = await twoPeople(browser, { receiverStaged: true });
  const first = testFile("first.bin", 300_000, 1);
  const { link } = await share(people.sender, [first]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  const second = testFile("second.bin", 200_000, 2);
  await sendMore(people.sender, [second]);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  const earlier = people.receiver.getByTestId("earlier");
  const save = async (f: TestFile, where = people.receiver.getByTestId("staged-save")) =>
    expect(
      await download(people.receiver, () =>
        where.getByRole("button", { name: `Save ${f.name}` }).click(),
      ),
    ).toEqual({ name: f.name, size: f.buffer.length, sha256: sha256(f.buffer) });
  await save(first, earlier);
  await expect(earlier.getByRole("button", { name: "Saved" })).toBeVisible();
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 30_000 });
  await save(second);
  // Still marked as saved, and the second one sits in its own place.
  await expect(earlier.getByRole("button", { name: "Saved" })).toBeVisible();
  await people.close();
});

test("offers a new link once the receiver has left", async ({ browser }) => {
  const people = await twoPeople(browser);
  const { link } = await share(people.sender, [testFile("a.bin", 1000)]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.sender.getByTestId("still-there")).toBeVisible({ timeout: 30_000 });
  const next = testFile("b.bin", 2000, 2);
  await people.sender.getByTestId("still-there").getByTestId("file-input").setInputFiles([next]);
  await expect(people.sender.getByTestId("send-more")).toContainText("same person");
  await people.receiver.close();
  await expect(people.sender.getByTestId("send-more")).toContainText("They've left", {
    timeout: 15_000,
  });
  await people.sender.getByRole("button", { name: "Get a new link" }).click();
  await expect(people.sender.getByTestId("share-link")).toHaveValue(/\/r#1\./, {
    timeout: 15_000,
  });
  const fresh = await people.sender.getByTestId("share-link").inputValue();
  expect(fresh).not.toBe(link);
  const someone = await people.open();
  await someone.goto(fresh);
  await acceptOffer(someone);
  await expect(someone.getByTestId("done")).toBeVisible({ timeout: 30_000 });
  expect(await received(someone)).toEqual(seen(next));
  await people.close();
});

test("tells the receiver nothing more is coming once the sender moves on", async ({ browser }) => {
  const people = await twoPeople(browser);
  const { link } = await share(people.sender, [testFile("a.bin", 1000)]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("may-follow")).toBeVisible({ timeout: 30_000 });
  await people.sender.getByRole("button", { name: "Start a new transfer" }).click();
  await expect(people.receiver.getByTestId("may-follow")).toBeHidden({ timeout: 15_000 });
  await expect(people.receiver.getByTestId("done")).toBeVisible();
  await expect(people.sender.getByRole("button", { name: "Choose files" })).toBeVisible();
  await people.close();
});

test("a declined second batch leaves the first one in place", async ({ browser }) => {
  const people = await twoPeople(browser);
  const first = testFile("a.bin", 1000);
  const { link } = await share(people.sender, [first]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await sendMore(people.sender, [testFile("b.bin", 2000)]);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  await people.receiver.getByRole("button", { name: "Decline" }).click();
  await expect(people.sender.getByTestId("error")).toHaveAttribute("data-code", "E_DECLINED", {
    timeout: 15_000,
  });
  expect(await received(people.receiver)).toEqual(seen(first));
  await people.close();
});
