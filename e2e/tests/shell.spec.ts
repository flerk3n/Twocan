import { expect, test } from "./fixtures.ts";
import { testFile } from "./transfer-helpers.ts";

test("home renders under the production CSP with no errors", async ({ cleanPage: page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Drop files");
  await expect(page.locator("[data-tier]")).toHaveAttribute("data-tier", "full");
});

test("serves the security headers", async ({ request }) => {
  const res = await request.get("/");
  const csp = res.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("require-trusted-types-for 'script'");
  expect(res.headers()["referrer-policy"]).toBe("no-referrer");
});

test("theme toggle cycles system → light → dark and persists", async ({ cleanPage: page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const html = page.locator("html");
  const toggle = page.getByRole("button", { name: /^Theme:/ });

  await expect(html).not.toHaveClass(/dark/);
  await toggle.click(); // → light
  await toggle.click(); // → dark
  await expect(html).toHaveClass(/dark/);

  await page.reload();
  await expect(html).toHaveClass(/dark/);
});

test("shows the unsupported screen without WebRTC", async ({ cleanPage: page }) => {
  await page.addInitScript(() => {
    // @ts-expect-error simulate a browser without WebRTC
    delete window.RTCPeerConnection;
  });
  await page.goto("/");
  await expect(page.getByTestId("unsupported-browser")).toBeVisible();
  await expect(page.getByText("webrtc")).toBeAttached();
});

test("two independent browser contexts load side by side", async ({ browser }) => {
  const sender = await browser.newContext();
  const receiver = await browser.newContext();
  const [a, b] = await Promise.all([sender.newPage(), receiver.newPage()]);
  await Promise.all([a.goto("/"), b.goto("/")]);
  await expect(a.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(b.getByRole("heading", { level: 1 })).toBeVisible();
  await Promise.all([sender.close(), receiver.close()]);
});

test("scrolling carries the trip from one end to the other", async ({ cleanPage: page }) => {
  await page.goto("/");
  // A live scene with a graphics chip, a picture without one (as in CI).
  await expect(page.getByTestId("scene")).toHaveAttribute("data-scene", /live|fallback/, {
    timeout: 20_000,
  });
  const trip = () =>
    page.evaluate(() => {
      const track = document.querySelector<HTMLElement>("[style*='--trip']");
      return Number(track?.style.getPropertyValue("--trip"));
    });
  expect(await trip()).toBe(0);
  await page.getByRole("heading", { name: "It takes two" }).scrollIntoViewIfNeeded();
  await expect.poll(trip).toBeGreaterThan(0.8);
  await page.getByRole("button", { name: "Send files" }).click();
  await expect(page.getByRole("button", { name: "Choose files" })).toBeFocused();
  await expect.poll(trip).toBe(0);
});

test("works with reduced motion and never scrolls sideways", async ({ cleanPage: page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 780 });
    for (const path of ["/", "/receive"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(extra, `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});

test("files added halfway down the page bring the share card into view", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("heading", { name: "It takes two" }).scrollIntoViewIfNeeded();
  await page
    .getByTestId("file-input")
    .first()
    .setInputFiles([testFile("a.bin", 1000)]);
  await expect(page.getByTestId("share-link")).toBeInViewport({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "It takes two" })).toHaveCount(0);
});

test("shows a loader while the 3D scene is slow to arrive, without blocking the page", async ({
  cleanPage: page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/journey-scene/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByTestId("scene-loader")).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose files" })).toBeEnabled();
  release();
  await expect(page.getByTestId("scene-loader")).toHaveCount(0, { timeout: 20_000 });
});

test("shared links have a preview, and its image exists", async ({ request }) => {
  const html = await (await request.get("/r")).text();
  const site = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1] ?? "";
  const image = /property="og:image" content="([^"]+)"/.exec(html)?.[1] ?? "";
  expect(image.startsWith(site)).toBe(true);
  const res = await request.get(new URL(image).pathname);
  expect(res.headers()["content-type"]).toBe("image/jpeg");
});

test("tries again when the 3D code fails to load", async ({ page }) => {
  let requests = 0;
  await page.route(/journey-scene/, (route) =>
    // What the host sends for a file it does not have yet.
    ++requests === 1
      ? route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
      : route.continue(),
  );
  await page.goto("/");
  await expect(page.getByTestId("scene")).toHaveAttribute("data-scene", /live|fallback/, {
    timeout: 20_000,
  });
  expect(requests).toBeGreaterThan(1);
});
