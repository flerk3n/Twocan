import { test as base, expect, type Page } from "@playwright/test";

/** Collects CSP violations and page errors; every test fails if any occur. */
async function guard(page: Page): Promise<() => void> {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  return () => expect(problems, problems.join("\n")).toEqual([]);
}

export const test = base.extend<{ cleanPage: Page }>({
  cleanPage: async ({ page }, use) => {
    const check = await guard(page);
    await use(page);
    check();
  },
});

export { expect };
