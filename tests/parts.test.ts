import assert from "node:assert/strict";
import { test } from "node:test";
import { redactor } from "../src/detector/redact.ts";
import { limiter, type ActionReport } from "../src/detector/scan.ts";
import { changesBetween, sameChange } from "../src/detector/state.ts";
import { htmlReport } from "../src/report/html.ts";
import { markdownReport } from "../src/report/markdown.ts";
import { textReport } from "../src/report/text.ts";

test("state changes are found whatever the row order", () => {
  const before = { a: [{ id: 1, v: 1 }, { id: 2, v: 2 }], gone: [{ id: 9 }] };
  assert.deepEqual(changesBetween(before, { gone: [{ id: 9 }], a: [{ v: 2, id: 2 }, { v: 1, id: 1 }] }), []);
  const change = changesBetween(before, { a: [{ id: 1, v: 5 }, { id: 2, v: 2 }], gone: [] });
  assert.deepEqual(change, [{ table: "a", added: ["id=1, v=5"], removed: ["id=1, v=1"] }, { table: "gone", added: [], removed: ["id=9"] }]);
  assert.ok(!sameChange(change, []));
  assert.equal(changesBetween({ a: [{ x: 1 }, { x: 1 }] }, { a: [{ x: 1 }] })[0]!.removed.length, 1);
});

test("passwords and tokens never reach a report", () => {
  const { hide, hideText } = redactor("p@ss 1");
  const hidden = JSON.stringify(hide({ password: "other", note: "it is p@ss 1", list: [{ csrfToken: "abc", amount: 5 }] }));
  assert.ok(!/p@ss|other|abc/.test(hidden), hidden);
  assert.match(hidden, /"amount":5/);
  assert.equal(hideText("/x?p=p%40ss%201"), "/x?p=[hidden]");
});

test("the limiter never runs more than it should", async () => {
  const limit = limiter(3);
  let active = 0;
  let most = 0;
  await Promise.allSettled(Array.from({ length: 20 }, (_, index) => limit(async () => {
    most = Math.max(most, ++active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active--;
    if (index % 4 === 0) throw new Error("a failing run must free its place");
  })));
  assert.equal(most, 3);
});

test("text from the scanned site cannot become HTML in the report", async () => {
  const nasty = `<img src=x onerror="alert(1)">`;
  const report: ActionReport = {
    target: nasty, id: nasty, action: nasty, tool: nasty, hints: null, verdict: "inconclusive", risk: null, changedOnAgentPath: false, problem: nasty,
    guards: [{ guard: "password", onScreen: true, onAgentPath: false, serverEnforces: "no", label: "Lost", reason: nasty }],
    runs: [{ run: nasty, checkpoints: [], refusals: [], reply: nasty, change: [{ table: nasty, added: [nasty], removed: [] }], requests: [{ method: "POST", path: nasty, body: { a: nasty }, status: 200 }] }],
  };
  const html = await htmlReport({ app: nasty, chrome: "1", ranAt: "2026-12-28T00:00:00Z" }, [report]);
  assert.ok(!html.includes("<img"));
});

test("text from the scanned site cannot break out of the Markdown or terminal report", () => {
  const nasty = "x | y\n::error::boo <img src=x> [a](http://evil.example) \u001b[31m";
  const report: ActionReport = {
    target: "t", id: "i", action: nasty, tool: "t", hints: null, verdict: "inconclusive", risk: null, changedOnAgentPath: false, problem: nasty, guards: [], runs: [],
  };
  const markdown = markdownReport({ app: "a", chrome: "1", ranAt: "" }, [report]);
  assert.ok(!/<img|\[a\]|::error|\u001b/.test(markdown), markdown);
  assert.equal(markdown.split("\n").filter((line) => line.startsWith("| t |")).length, 1);
  assert.ok(!/^::|\u001b/m.test(textReport([{ ...report, action: "Pay" }])));
});
