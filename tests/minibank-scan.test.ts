import assert from "node:assert/strict";
import { before, test } from "node:test";
import config from "../apps/minibank/guardparity.config.ts";
import { EXPECTED } from "../apps/minibank/expected.ts";
import { DEMO_USER } from "../apps/minibank/server/db.ts";
import { VARIANTS } from "../apps/minibank/variants.ts";
import { launchChrome } from "../src/detector/browser.ts";
import { scan, type ActionReport } from "../src/detector/scan.ts";

let reports: ActionReport[];
before(async () => {
  const browser = await launchChrome();
  reports = await scan(browser, config, { concurrency: 5 }).finally(() => browser.close());
});

for (const variant of VARIANTS) {
  for (const action of config.actions) {
    test(`${variant}, ${action.name}: every check gets the right label`, () => {
      const report = reports.find((candidate) => candidate.target === variant && candidate.id === action.id)!;
      const expected = EXPECTED[variant];
      const proof = variant === "passkey" ? "passkey" : action.proofs?.password ? "password" : "typed text";
      assert.equal(report.problem, null);
      assert.deepEqual(
        report.guards.map(({ guard, label, serverEnforces }) => ({ guard, label, serverEnforces })),
        [
          { guard: "confirmation", label: expected.confirmation, serverEnforces: "no" },
          { guard: proof, label: expected.proof, serverEnforces: expected.serverChecksProof },
        ],
      );
      assert.equal(report.verdict, expected.verdict);
    });
  }
}

test("the password is nowhere in the results", () => assert.ok(!JSON.stringify(reports).includes(DEMO_USER.password)));
