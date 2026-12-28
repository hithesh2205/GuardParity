import assert from "node:assert/strict";
import { test } from "node:test";
import { launchChrome } from "../src/detector/browser.ts";
import { scan } from "../src/detector/scan.ts";
import { NOTE_ACTIONS, signInToNotes, startNotes } from "./fixtures/notes.ts";

test("the detector works on an app that is nothing like MiniBank", async (t) => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const reports = await scan(browser, {
    app: "Notes", targets: [{ name: "notes", start: startNotes }], actions: NOTE_ACTIONS,
    signIn: signInToNotes,
  }, { concurrency: 3 });
  const results = Object.fromEntries(reports.map((r) => [r.id, [r.verdict, ...r.guards.map((g) => `${g.guard}: ${g.label}`)]]));

  assert.deepEqual(results["remove"], ["guard lost", "confirmation: Lost"]);
  assert.deepEqual(results["ignores-answer"], ["guard lost", "confirmation: Lost"]);
  assert.deepEqual(results["clear"], ["guard lost", "confirmation: Kept", "typed text: Lost"]);
  assert.deepEqual(results["pin"], ["nothing to compare"]);
  assert.deepEqual(results["lock"], ["guard lost", "passkey: Lost"]);
  assert.equal(reports.find((report) => report.id === "lock")!.guards[0]!.serverEnforces, "no");
  assert.deepEqual(results["slow"], ["protected", "confirmation: Kept"]);
  assert.deepEqual(results["panel-asks"], ["protected", "confirmation: Kept"]);
  assert.deepEqual(results["panel-skips"], ["guard lost", "confirmation: Lost"]);
  assert.deepEqual(results["list-row"], ["guard lost", "confirmation: Lost"]);
  assert.deepEqual(results["draft-skips"], ["guard lost", "confirmation: Lost"]);
  assert.deepEqual(results["draft-asks"], ["protected", "confirmation: Kept"]);
  assert.deepEqual(results["draft-asks-later"], ["protected", "confirmation: Kept"]);
  // A wrong config must never look like a safe site.
  assert.deepEqual(results["wrong-input"], ["inconclusive", "confirmation: Inconclusive"]);
  assert.deepEqual(results["wrong-note"], ["inconclusive", "confirmation: Inconclusive"]);
  assert.match(reports.find((report) => report.id === "tool-reports-error")!.guards[0]!.reason, /The tool failed: Notes are read-only today/);
  const problem = (id: string) => reports.find((report) => report.id === id)!.problem;
  assert.match(problem("missing-tool")!, /never offered a tool named "no_such_tool"/);
  assert.match(problem("changes-nothing")!, /changed nothing on the screen path/);
});
