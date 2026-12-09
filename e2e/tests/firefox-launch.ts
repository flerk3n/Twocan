import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { firefox, type LaunchOptions } from "@playwright/test";

/**
 * Launch options for Playwright's Firefox.
 *
 * On macOS 27, a Firefox started from a terminal cannot touch ~/Library/Application Support/Firefox
 * (the OS privacy layer blocks it), so it exits with "Could not find profile folder". Gecko picks
 * that folder from the Vendor/Name in application.ini, so on macOS we start the same binary with a
 * renamed copy of that file (`-app`, which must be the first argument, hence the wrapper script).
 * The installed browser is not modified. Upstream: microsoft/playwright#42768.
 */
export function firefoxLaunchOptions(): LaunchOptions {
  if (process.platform !== "darwin") return {};
  const binary = firefox.executablePath();
  const resources = join(dirname(binary), "..", "Resources");
  const dir = join(tmpdir(), "twocan-e2e-firefox");
  mkdirSync(dir, { recursive: true });
  const ini = readFileSync(join(resources, "application.ini"), "utf8")
    .replace(/^Vendor=.*$/m, "Vendor=TwocanE2E")
    .replace(/^Name=.*$/m, "Name=TwocanE2EFirefox");
  writeFileSync(join(dir, "application.ini"), ini);
  try {
    symlinkSync(join(resources, "browser", "omni.ja"), join(dir, "omni.ja"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const wrapper = join(dir, "firefox");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec "${binary}" -app "${join(dir, "application.ini")}" "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  return { executablePath: wrapper };
}
