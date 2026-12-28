import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Browser as BrowserName, computeExecutablePath } from "@puppeteer/browsers";
import { chromium, type Browser } from "playwright-core";
import { CHROME_ARGS, CHROME_BUILD } from "../adapter/webmcp.ts";

export const CHROME_CACHE = path.join(os.homedir(), ".cache", "guardparity");

/** Starts the pinned Chrome, never the one installed for everyday use. */
export async function launchChrome(options: { headless?: boolean } = {}): Promise<Browser> {
  const executablePath = computeExecutablePath({ browser: BrowserName.CHROME, buildId: CHROME_BUILD, cacheDir: CHROME_CACHE });
  if (!existsSync(executablePath)) {
    throw new Error(`Chrome ${CHROME_BUILD} is not installed. Run: npm run setup:chrome`);
  }
  return chromium.launch({ executablePath, args: CHROME_ARGS, headless: options.headless ?? true });
}
