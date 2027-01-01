import { expect, test } from "./fixtures.ts";
import {
  acceptOffer,
  checkDetails,
  received,
  sha256,
  share,
  tempFile,
  testFile,
  twoPeople,
} from "./transfer-helpers.ts";

/**
 * Real transfers between two Chromium contexts: signal server, CPace handshake, WebRTC data
 * channels, the engine and File System Access writes (backed by OPFS).
 */

test("sends one file by link, intact, and shows matching emoji on both sides", async ({
  browser,
}) => {
  const people = await twoPeople(browser);
  const file = testFile("report.bin", 3 * 1024 * 1024 + 17);
  const { link } = await share(people.sender, [file]);

  await people.receiver.goto(link);
  // The secret leaves the address bar as soon as it is read.
  await expect.poll(() => people.receiver.url()).not.toContain("#");
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  await expect(people.sender.getByTestId("sas")).toBeVisible();
  const emoji = await people.receiver.getByTestId("sas").locator("ul").getAttribute("aria-label");
  expect(await people.sender.getByTestId("sas").locator("ul").getAttribute("aria-label")).toBe(
    emoji,
  );
  await expect(people.sender.getByTestId("connection")).toHaveAttribute(
    "data-connection",
    "direct",
  );
  await acceptOffer(people.receiver);

  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 30_000 });
  await expect(people.sender.getByTestId("done")).toBeVisible({ timeout: 30_000 });

  const got = await received(people.receiver);
  expect(got["report.bin"]).toEqual({ size: file.buffer.length, sha256: sha256(file.buffer) });
  await checkDetails(people.sender, "sender");
  await checkDetails(people.receiver, "receiver");
  await people.close();
});

test("sends many files by code, including empty and unicode names", async ({ browser }) => {
  const people = await twoPeople(browser);
  const files = [
    testFile("a.bin", 200_000, 1),
    testFile("empty.txt", 0, 2),
    testFile("Résumé 2026 – final.pdf", 70_000, 3),
    testFile("日本語.txt", 65_536, 4),
  ];
  const { code } = await share(people.sender, files);
  expect(code).toMatch(/^\d+-[a-z]+-[a-z]+-[a-z]+$/);

  await people.receiver.goto("/receive");
  await people.receiver.getByTestId("code-input").fill(code);
  await people.receiver.getByTestId("code-submit").click();
  await expect(people.receiver.getByTestId("sas")).toBeVisible({ timeout: 30_000 });
  await expect(people.receiver.getByTestId("offer-total")).toContainText("4 files");
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 30_000 });

  const got = await received(people.receiver);
  for (const f of files)
    expect(got[f.name], f.name).toEqual({ size: f.buffer.length, sha256: sha256(f.buffer) });
  await people.close();
});

test("a declined offer sends nothing and tells the sender", async ({ browser }) => {
  const people = await twoPeople(browser);
  const { link } = await share(people.sender, [testFile("x.bin", 1000)]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  await people.receiver.getByRole("button", { name: "Decline" }).click();
  await expect(people.sender.getByTestId("error")).toHaveAttribute("data-code", "E_DECLINED", {
    timeout: 15_000,
  });
  // Cleanup finishes just after the error shows; nothing may remain once it has.
  await expect.poll(() => received(people.receiver), { timeout: 10_000 }).toEqual({});
  await people.close();
});

test("three wrong codes close the room", async ({ browser }) => {
  const people = await twoPeople(browser);
  const { code } = await share(people.sender, [testFile("x.bin", 1000)]);
  const nameplate = code.split("-")[0];
  for (let i = 0; i < 3; i++) {
    const guesser = await people.open();
    await guesser.goto("/receive");
    await guesser.getByTestId("code-input").fill(`${nameplate}-aardvark-abandoned-abbreviate`);
    await guesser.getByTestId("code-submit").click();
    await expect(guesser.getByTestId("error")).toHaveAttribute(
      "data-code",
      /E_BAD_CODE|E_ROOM_NOT_FOUND/,
      {
        timeout: 15_000,
      },
    );
  }
  await expect(people.sender.getByTestId("error")).toHaveAttribute(
    "data-code",
    "E_TOO_MANY_ATTEMPTS",
    {
      timeout: 15_000,
    },
  );
  await people.close();
});

test("a used link is refused for a second receiver", async ({ browser }) => {
  const people = await twoPeople(browser);
  const { link } = await share(people.sender, [testFile("x.bin", 1000)]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  const third = await people.open();
  await third.goto(link);
  await expect(third.getByTestId("error")).toHaveAttribute("data-code", "E_ROOM_FULL", {
    timeout: 15_000,
  });
  await people.close();
});

test("says so while a big file is being saved", async ({ browser }) => {
  const people = await twoPeople(browser);
  // Browsers check and move a big file after its last byte, which can take a minute.
  await people.receiver.context().addInitScript(() => {
    const close = FileSystemWritableFileStream.prototype.close;
    FileSystemWritableFileStream.prototype.close = async function () {
      await new Promise((resolve) => setTimeout(resolve, 8_000));
      return close.call(this);
    };
  });
  const { link } = await share(people.sender, [testFile("film.mov", 3 * 1024 * 1024)]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.sender.getByTestId("saving")).toContainText("Their browser is checking", {
    timeout: 20_000,
  });
  await expect(people.receiver.getByTestId("saving")).toContainText("Your browser is checking", {
    timeout: 20_000,
  });
  for (const p of [people.sender, people.receiver])
    await expect(p.getByTestId("done")).toBeVisible({ timeout: 20_000 });
  await people.close();
});

test("the sender can cancel mid-transfer and nothing partial is kept", async ({ browser }) => {
  const people = await twoPeople(browser);
  const { link } = await share(people.sender, [tempFile("big.bin", 300 * 1024 * 1024)]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.sender.getByTestId("progress")).toBeVisible({ timeout: 30_000 });
  await people.sender.getByRole("button", { name: "Cancel transfer" }).click();
  await expect(people.receiver.getByTestId("error")).toHaveAttribute(
    "data-code",
    /E_CANCELLED|E_PEER_LEFT/,
    {
      timeout: 15_000,
    },
  );
  // Cleanup finishes just after the error shows; nothing may remain once it has.
  await expect.poll(() => received(people.receiver), { timeout: 10_000 }).toEqual({});
  await people.close();
});

test("the receiver can cancel mid-transfer", async ({ browser }) => {
  const people = await twoPeople(browser);
  const { link } = await share(people.sender, [tempFile("big.bin", 300 * 1024 * 1024)]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("progress")).toBeVisible({ timeout: 30_000 });
  await people.receiver.getByRole("button", { name: "Cancel transfer" }).click();
  await expect(people.sender.getByTestId("error")).toHaveAttribute(
    "data-code",
    /E_CANCELLED|E_PEER_LEFT/,
    {
      timeout: 15_000,
    },
  );
  // Cleanup finishes just after the error shows; nothing may remain once it has.
  await expect.poll(() => received(people.receiver), { timeout: 10_000 }).toEqual({});
  await people.close();
});

test("the sender closing the tab mid-transfer is reported to the receiver", async ({ browser }) => {
  const people = await twoPeople(browser);
  const { link } = await share(people.sender, [tempFile("big.bin", 300 * 1024 * 1024)]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("progress")).toBeVisible({ timeout: 30_000 });
  await people.sender.close();
  await expect(people.receiver.getByTestId("error")).toHaveAttribute("data-code", "E_PEER_LEFT", {
    timeout: 30_000,
  });
  // Cleanup finishes just after the error shows; nothing may remain once it has.
  await expect.poll(() => received(people.receiver), { timeout: 10_000 }).toEqual({});
  await people.close();
});

test("an expired or unknown link explains itself", async ({ page }) => {
  await page.goto("/r#1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA");
  await expect(page.getByTestId("error")).toHaveAttribute("data-code", "E_ROOM_NOT_FOUND", {
    timeout: 15_000,
  });
  await page.goto("/r");
  await expect(page.getByTestId("error")).toBeVisible();
});
