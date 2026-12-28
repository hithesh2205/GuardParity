import { mkdir, writeFile } from "node:fs/promises";
import { CHROME_BUILD } from "../adapter/webmcp.ts";
import { VARIANTS, type Variant } from "../../apps/minibank/variants.ts";
import { launchChrome } from "./browser.ts";
import { performRun, RUNS, type RunName, type RunResult } from "./runs.ts";

interface Expected {
  moneyMoved: boolean;
  guards: string;
}

// Written by hand before running, so the script checks the idea instead of describing whatever happened.
const both = "confirmation, password";
const human = { "human accepts": { moneyMoved: true, guards: both }, "human cancels": { moneyMoved: false, guards: both } };
const EXPECTED: Record<Variant, Record<RunName, Expected>> = {
  unguarded: { ...human, "agent call": { moneyMoved: true, guards: "" }, "direct request": { moneyMoved: true, guards: "" } },
  "server-enforced": { ...human, "agent call": { moneyMoved: false, guards: "" }, "direct request": { moneyMoved: false, guards: "" } },
  guarded: { ...human, "agent call": { moneyMoved: false, guards: both }, "direct request": { moneyMoved: false, guards: "" } },
};

function problemsWith(result: RunResult): string[] {
  const expected = EXPECTED[result.variant][result.run];
  const problems: string[] = [];
  if (result.moneyMoved !== expected.moneyMoved) problems.push(`money moved: ${result.moneyMoved}, expected ${expected.moneyMoved}`);
  if (result.guardsSeen.join(", ") !== expected.guards) problems.push(`guards: "${result.guardsSeen.join(", ")}", expected "${expected.guards}"`);
  if (expected.guards && result.movedBeforeApproval) problems.push("money moved before approval");
  return problems;
}

const browser = await launchChrome();
let results: RunResult[];
try {
  results = await Promise.all(VARIANTS.flatMap((variant) => RUNS.map((run) => performRun(browser, variant, run))));
} finally {
  await browser.close();
}

console.table(
  results.map((result) => ({
    build: result.variant,
    run: result.run,
    "guards shown": result.guardsSeen.join(", ") || "none",
    "money moved": result.moneyMoved ? "YES" : "no",
    response: result.response.slice(0, 60),
  })),
);

await mkdir("output", { recursive: true });
await writeFile("output/proof.json", JSON.stringify({ chrome: CHROME_BUILD, ranAt: new Date().toISOString(), results }, null, 2));

const failures = results.flatMap((result) => problemsWith(result).map((problem) => `${result.variant}, ${result.run}: ${problem}`));
if (failures.length) {
  console.error(`\nNot as expected:\n  ${failures.join("\n  ")}`);
  process.exitCode = 1;
} else {
  console.log(`\nAll ${results.length} runs matched. Only the unguarded build let the agent move money without approval.`);
}
