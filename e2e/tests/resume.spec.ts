import { chromium, type Page } from "@playwright/test";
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

/** Lets a test cut this page's connections: to the other browser, and to the signal server. */
const CUTTABLE = () => {
  const peers = new Set<RTCPeerConnection>();
  const sockets = new Set<WebSocket>();
  const Peer = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Peer {
    constructor(config?: RTCConfiguration) {
      super(config);
      peers.add(this);
    }
  };
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      sockets.add(this);
    }
  };
  Object.assign(window, {
    cut: (what: { sockets: boolean }) => {
      for (const p of peers) p.close();
      peers.clear();
      if (what.sockets) for (const s of sockets) s.close();
      sockets.clear();
    },
  });
};
const cut = (page: Page, what = { sockets: true }) =>
  page.evaluate((w) => (window as unknown as { cut(w: object): void }).cut(w), what);

/** Counts how often the page says it is reconnecting. That can be over in a few frames. */
const COUNT_RECONNECTS = () => {
  let shown = false;
  Object.assign(window, { reconnects: 0 });
  new MutationObserver(() => {
    const now = document.querySelector('[data-testid="reconnecting"]') !== null;
    if (now && !shown) (window as unknown as { reconnects: number }).reconnects++;
    shown = now;
  }).observe(document, { childList: true, subtree: true });
};
const reconnects = (page: Page) =>
  page.evaluate(() => (window as unknown as { reconnects: number }).reconnects);

const doneBytes = (page: Page) =>
  page.getByTestId("progress").getByText(/ of /).first().textContent();

test("continues where it stopped after either side loses its connections", async ({ browser }) => {
  test.setTimeout(120_000);
  const people = await twoPeople(browser);
  for (const p of [people.sender, people.receiver]) {
    await p.context().addInitScript(CUTTABLE);
    await p.context().addInitScript(COUNT_RECONNECTS);
  }
  await people.sender.context().addInitScript(`localStorage.setItem("twocan-lanes", "3")`);
  const size = 200 * 1024 * 1024;
  const { link } = await share(people.sender, [tempFile("big.bin", size), tempFile("b.bin", 999)]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("progress")).toBeVisible({ timeout: 30_000 });
  for (const [i, page] of [people.receiver, people.sender].entries()) {
    await expect.poll(() => doneBytes(page)).toMatch(/[1-9][\d.]* MB of/);
    await cut(page);
    for (const p of [people.sender, people.receiver])
      await expect.poll(() => reconnects(p), { timeout: 15_000 }).toBe(i + 1);
    await expect(people.receiver.getByTestId("reconnecting")).toBeHidden({ timeout: 30_000 });
  }
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 50_000 });
  await expect(people.receiver.getByTestId("done")).toHaveAttribute("data-failed", "0");
  await expect(people.sender.getByTestId("done")).toBeVisible();
  expect(await receivedSizes(people.receiver)).toEqual({ "big.bin": size, "b.bin": 999 });
  await people.close();
});

test("survives one side falling silent for a while, like a laptop asleep", async ({ browser }) => {
  test.skip(process.platform === "win32", "needs signals to freeze a browser");
  test.setTimeout(120_000);
  const server = await chromium.launchServer();
  const other = await chromium.connect(server.wsEndpoint());
  // The browser and its helpers are one process group. Frozen, it answers nothing at all.
  const signal = (name: "SIGSTOP" | "SIGCONT") => process.kill(-(server.process().pid ?? 0), name);
  try {
    const { sender, close } = await twoPeople(browser);
    const { receiver, close: closeOther } = await twoPeople(other);
    const size = 200 * 1024 * 1024;
    const { link } = await share(sender, [tempFile("big.bin", size)]);
    await receiver.goto(link);
    await acceptOffer(receiver);
    await expect.poll(() => doneBytes(receiver)).toMatch(/[1-9][\d.]* MB of/);
    signal("SIGSTOP");
    try {
      await expect(sender.getByTestId("reconnecting")).toBeVisible({ timeout: 30_000 });
      // Long enough for a whole attempt to fail.
      await sender.waitForTimeout(15_000);
    } finally {
      signal("SIGCONT");
    }
    await expect(receiver.getByTestId("done")).toBeVisible({ timeout: 60_000 });
    await expect(receiver.getByTestId("done")).toHaveAttribute("data-failed", "0");
    expect(await receivedSizes(receiver)).toEqual({ "big.bin": size });
    await close();
    await closeOther();
  } finally {
    await server.close();
  }
});

test("a drop while the offer is on screen does not lose the offer", async ({ browser }) => {
  const people = await twoPeople(browser);
  await people.receiver.context().addInitScript(CUTTABLE);
  const file = testFile("small.bin", 3 * 1024 * 1024 + 1, 4);
  const { link } = await share(people.sender, [file]);
  await people.receiver.goto(link);
  await expect(people.receiver.getByTestId("offer")).toBeVisible({ timeout: 30_000 });
  await cut(people.receiver);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 40_000 });
  const got = await received(people.receiver);
  expect(got["small.bin"]).toEqual({ size: file.buffer.length, sha256: sha256(file.buffer) });
  await people.close();
});

test("more can be sent after the connection dropped between batches", async ({ browser }) => {
  test.setTimeout(90_000);
  const people = await twoPeople(browser);
  for (const p of [people.sender, people.receiver]) await p.context().addInitScript(CUTTABLE);
  const first = testFile("first.bin", 100_000, 1);
  const second = testFile("second.bin", 3_000_000, 2);
  const { link } = await share(people.sender, [first]);
  await people.receiver.goto(link);
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("may-follow")).toBeVisible({ timeout: 30_000 });
  await cut(people.receiver);
  const more = people.sender.getByTestId("still-there");
  await more.getByTestId("file-input").setInputFiles([second]);
  // Right away, while the connection is still coming back.
  await people.sender.getByRole("button", { name: "Send 1 file" }).click();
  await acceptOffer(people.receiver);
  await expect(people.receiver.getByTestId("done")).toBeVisible({ timeout: 30_000 });
  const got = await received(people.receiver);
  expect(got["second.bin"]?.sha256).toBe(sha256(second.buffer));
  expect(Object.keys(got).sort()).toEqual(["first.bin", "second.bin"]);
  await people.close();
});
