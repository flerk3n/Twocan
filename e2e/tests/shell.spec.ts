import { expect, test } from "./fixtures.ts";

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
