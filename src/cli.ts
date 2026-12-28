#!/usr/bin/env node
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { CHROME_BUILD } from "./adapter/webmcp.ts";
import { launchChrome } from "./detector/browser.ts";
import type { ScanConfig } from "./detector/config.ts";
import { scan } from "./detector/scan.ts";
import { htmlReport } from "./report/html.ts";
import { markdownReport } from "./report/markdown.ts";
import { isUnprotected, textReport } from "./report/text.ts";

const HELP = `Usage: guardparity scan <config file> [options]

  --target <name>   Scan only this version of the app. Repeat for more.
  --action <id>     Scan only this action. Repeat for more.
  --out <folder>    Where to write the reports (default: output)
  --strict          Also fail when a check is only left to the agent

Exit code: 0 nothing unprotected, 1 an approval is missing, 2 something could not be judged.`;

/** Keeps the names asked for, and complains about any that do not exist. */
function pick<T>(items: T[], nameOf: (item: T) => string, wanted: string[] | undefined, kind: string): T[] {
  if (!wanted) return items;
  const unknown = wanted.filter((name) => !items.some((item) => nameOf(item) === name));
  if (unknown.length) throw new Error(`No ${kind} called ${unknown.join(", ")}. Choose from: ${items.map(nameOf).join(", ")}`);
  return items.filter((item) => wanted.includes(nameOf(item)));
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      target: { type: "string", multiple: true },
      action: { type: "string", multiple: true },
      strict: { type: "boolean", default: false },
      out: { type: "string", default: "output" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, configFile] = positionals;
  if (values.help || command !== "scan" || !configFile) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }

  const { default: loaded } = (await import(pathToFileURL(path.resolve(configFile)).href)) as { default: ScanConfig };
  const config: ScanConfig = {
    ...loaded,
    targets: pick(loaded.targets, (target) => target.name, values.target, "target"),
    actions: pick(loaded.actions, (action) => action.id, values.action, "action"),
  };

  const browser = await launchChrome();
  const reports = await scan(browser, config, { concurrency: Math.max(2, Math.min(6, os.availableParallelism() - 2)) }).finally(() => browser.close());

  const info = { app: config.app, chrome: CHROME_BUILD, ranAt: new Date().toISOString() };
  await mkdir(values.out, { recursive: true });
  await Promise.all([
    writeFile(path.join(values.out, "report.json"), JSON.stringify({ ...info, actions: reports }, null, 2)),
    writeFile(path.join(values.out, "report.html"), await htmlReport(info, reports)),
  ]);
  // GitHub shows this on the page of the workflow run.
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdownReport(info, reports));

  console.log(textReport(reports));
  console.log(`\nFull report: ${path.resolve(values.out, "report.html")}`);

  if (reports.some((report) => isUnprotected(report) || (values.strict && report.verdict === "depends on the agent"))) return 1;
  return reports.some((report) => report.verdict === "inconclusive") ? 2 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
