import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRupees } from "../apps/minibank/client/money.ts";

test("reads rupee amounts the way people type them", () => {
  assert.equal(parseRupees("10,000"), 1_000_000);
  assert.equal(parseRupees("₹ 750.5"), 75_050);
  assert.equal(parseRupees("1.15"), 115);
  for (const bad of ["", "0", "-5", "1.234", "abc", "1e3"]) assert.equal(parseRupees(bad), null, bad);
});
