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

/** Several connections side by side, forced on because two tabs on one machine never need them. */
const lanes = (n: number) => `localStorage.setItem("twocan-lanes", "${n}")`;

test("spreads a transfer over several connections and it arrives intact", async ({ browser }) => {
  const people = await twoPeople(browser);
  await people.sender.context().addInitScript(lanes(4));
  const file = testFile("wide.bin", 24 * 1024 * 1024 + 5, 7);
  const { link } = await share(people.sender, [file, testFile("tail.bin", 10, 8)]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  for (const page of [people.sender, people.receiver]) {
    await page.getByTestId("details-toggle").click();
    await expect(page.getByTestId("details-lanes")).toHaveText("4", { timeout: 20_000 });
  }
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 30_000 });
  const got = await received(people.receiver);
  expect(got["wide.bin"]).toEqual({ size: file.buffer.length, sha256: sha256(file.buffer) });
  await people.close();
});

test("keeps going when extra connections die mid-transfer", async ({ browser }) => {
  const people = await twoPeople(browser);
  await people.sender.context().addInitScript(lanes(4));
  // Keeps a handle on the extra connections: they are the ones with a "lane" channel.
  await people.sender.context().addInitScript(() => {
    const open: RTCPeerConnection[] = [];
    Object.assign(window, { killLanes: () => open.splice(0).map((pc) => pc.close()).length });
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (label, init) {
      if (label === "lane") open.push(this);
      return create.call(this, label, init);
    };
  });
  const size = 200 * 1024 * 1024;
  const { link } = await share(people.sender, [tempFile("big.bin", size)]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  await people.sender.getByTestId("details-toggle").click();
  await expect(people.sender.getByTestId("details-lanes")).toHaveText("4", { timeout: 20_000 });
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("progress")).toBeVisible({ timeout: 30_000 });
  const killed = await people.sender.evaluate(() =>
    (window as unknown as { killLanes: () => number }).killLanes(),
  );
  expect(killed).toBe(3);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 55_000 });
  // The engine checks every chunk and the whole file's hash before it reports success.
  await expect(people.receiver.getByTestId("done")).toHaveAttribute("data-failed", "0");
  expect((await receivedSizes(people.receiver))["big.bin"]).toBe(size);
  await people.close();
});
