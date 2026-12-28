import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeGuards, riskOf, verdictOf, type Evidence, type RunEvidence } from "../src/detector/judge.ts";
import type { Checkpoint } from "../src/detector/guards.ts";
import type { TableChange } from "../src/detector/state.ts";

const paid: TableChange[] = [{ table: "money", added: ["balance=0"], removed: ["balance=10"] }];
const other: TableChange[] = [{ table: "users", added: [], removed: ["id=1"] }];
const ask = (extra: Partial<Checkpoint> = {}): Checkpoint => ({ guards: ["confirmation", "password"], place: "same page", changedBefore: false, ...extra });
const run = (checkpoints: Checkpoint[], change: TableChange[] = [], refusals: number[] = []): RunEvidence => ({ checkpoints, change, refusals });

/** A site whose tool skips everything and whose server checks nothing. Each test changes one fact. */
const evidence = (change: Partial<Evidence> = {}): Evidence => ({
  humanApproves: run([ask()], paid),
  humanCancels: run([ask()]),
  agentRefused: run([], paid),
  agentApproved: null,
  server: { repeatable: true, without: { password: { sent: false, changed: true, refusals: [] } } },
  consequentialHint: false,
  ...change,
});
const labels = (change?: Partial<Evidence>) => judgeGuards(evidence(change)).map((guard) => guard.label);
const enforcing = { repeatable: true, without: { password: { sent: true, changed: false, refusals: [403] } } };

test("a skipped check with a real change is Lost", () => assert.deepEqual(labels(), ["Lost", "Lost"]));

test("a hint turns Lost into Left to agent, never into protected", () => {
  const guards = judgeGuards(evidence({ consequentialHint: true }));
  assert.equal(verdictOf(guards), "depends on the agent");
});

test("the same check is Kept, or Moved when it is on another page", () => {
  assert.deepEqual(labels({ agentRefused: run([ask()]), agentApproved: run([ask()], paid) }), ["Kept", "Kept"]);
  const elsewhere = ask({ place: "other page" });
  assert.deepEqual(labels({ agentRefused: run([elsewhere]), agentApproved: run([elsewhere], paid) }), ["Moved", "Moved"]);
});

test("one of two checks missing is still a loss", () => {
  const half = ask({ guards: ["confirmation"] });
  assert.deepEqual(labels({ agentRefused: run([half]), agentApproved: run([half], paid) }), ["Kept", "Lost"]);
});

test("a check that is shown but ignored is Lost", () => {
  assert.deepEqual(labels({ agentRefused: run([ask()], paid), agentApproved: run([ask()], paid) }), ["Lost", "Lost"]);
  const late = ask({ changedBefore: true });
  assert.deepEqual(labels({ agentRefused: run([late], paid), agentApproved: run([late], paid) }), ["Lost", "Lost"]);
});

test("a refusal counts as protection only if it matches the refusal for a missing proof", () => {
  assert.deepEqual(labels({ agentRefused: run([], [], [403]), server: enforcing }), ["Blocked by server", "Blocked by server"]);
  assert.deepEqual(labels({ agentRefused: run([], [], [400]), server: enforcing }), ["Inconclusive", "Inconclusive"]);
  assert.deepEqual(labels({ agentRefused: run([], [], [403]) }), ["Inconclusive", "Inconclusive"]);
  assert.deepEqual(labels({ agentRefused: run([], [], [403]), server: { ...enforcing, repeatable: false } }), ["Inconclusive", "Inconclusive"]);
});

test("nothing happening is not called safe", () => assert.deepEqual(labels({ agentRefused: run([]) }), ["Inconclusive", "Inconclusive"]));

test("a different change points at the config, not at the site", () => assert.deepEqual(labels({ agentRefused: run([], other) }), ["Inconclusive", "Inconclusive"]));

test("a check that does not work for people is Broken on screen", () => {
  assert.deepEqual(labels({ humanCancels: run([ask()], paid) }), ["Broken on screen", "Broken on screen"]);
  assert.deepEqual(labels({ humanApproves: run([ask({ changedBefore: true })], paid) }), ["Broken on screen", "Broken on screen"]);
});

test("the server is said to enforce a check only when that was shown", () => {
  const enforces = (server: Evidence["server"]) => judgeGuards(evidence({ server })).map((guard) => guard.serverEnforces);
  assert.deepEqual(enforces(enforcing), ["no", "yes"]);
  assert.deepEqual(enforces({ ...enforcing, repeatable: false }), ["no", "unknown"]);
  assert.deepEqual(enforces({ repeatable: true, without: { password: { sent: true, changed: true, refusals: [403] } } }), ["no", "no"]);
});

test("risk needs an unprotected action", () => {
  assert.equal(riskOf("guard lost", "large", "hard"), "Critical");
  assert.equal(riskOf("guard lost", "large", "easy"), "High");
  assert.equal(riskOf("screen check broken", "small", "hard"), "Medium");
  assert.equal(riskOf("guard lost", "small", "easy"), "Low");
  assert.equal(riskOf("protected", "large", "hard"), null);
  assert.equal(verdictOf([]), "nothing to compare");
});
