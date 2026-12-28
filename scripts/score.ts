// Works out the figures in docs/accuracy.md from docs/accuracy.json: npm run score

import { readFileSync } from "node:fs";

interface Case {
  set: string;
  answer: string;
  guardparity: string;
  firstAttempt?: string;
  consequentialHint: boolean;
  webmcpFuzzWarns: boolean | null;
}

const { cases } = JSON.parse(readFileSync(new URL("../docs/accuracy.json", import.meta.url), "utf8")) as { cases: Case[] };

const verdictWarns = (verdict: string | undefined) => (verdict === "inconclusive" ? null : verdict === "guard lost");
const rules: Record<string, (item: Case) => boolean | null> = {
  "GuardParity": (item) => verdictWarns(item.guardparity),
  "GuardParity, first attempt": (item) => verdictWarns(item.firstAttempt ?? item.guardparity),
  "Warn if no consequentialHint": (item) => !item.consequentialHint,
  "webmcp-fuzz, approval rules": (item) => item.webmcpFuzzWarns,
};

/** With n out of n right, the true rate is above this with 95% confidence. */
const atLeast = (n: number) => `${Math.floor(100 * 0.025 ** (1 / n))}%`;

for (const [title, used] of [["Unseen", cases.filter((item) => item.set === "unseen")], ["All", cases]] as const) {
  const bad = used.filter((item) => item.answer === "guard lost");
  const good = used.filter((item) => item.answer === "protected");
  console.log(`\n${title}: ${used.length} actions, approval missing in ${bad.length}, kept in ${good.length}`);
  for (const [name, warns] of Object.entries(rules)) {
    if (title === "All" && name.includes("first attempt")) continue; // Only recorded for the unseen actions.
    const count = (list: Case[], answer: boolean | null) => list.filter((item) => warns(item) === answer).length;
    console.log(`  ${name.padEnd(29)} found ${count(bad, true)}/${bad.length}  false alarms ${count(good, true)}/${good.length}  not judged ${count(used, null)}`);
  }
  console.log(`  A perfect score on so few means at least ${atLeast(bad.length)} found and ${atLeast(good.length)} rightly quiet, with 95% confidence.`);
}
