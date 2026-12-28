import { Browser, install } from "@puppeteer/browsers";
import { CHROME_BUILD } from "../src/adapter/webmcp.ts";
import { CHROME_CACHE } from "../src/detector/browser.ts";

const { executablePath } = await install({ browser: Browser.CHROME, buildId: CHROME_BUILD, cacheDir: CHROME_CACHE });
console.log(`Chrome ${CHROME_BUILD} is ready: ${executablePath}`);
