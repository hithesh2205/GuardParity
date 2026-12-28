import assert from "node:assert/strict";
import { test } from "node:test";
import { callTool, listTools, waitForTool } from "../src/adapter/webmcp.ts";
import { launchChrome } from "../src/runner/browser.ts";
import { readMoney, startBank } from "../src/runner/bank.ts";
import { DEMO_USER } from "../apps/minibank/server/db.ts";

// Needs the client bundle and the pinned Chrome: npm run build, npm run setup:chrome.
test("guarded: a transfer an agent asked for goes through once the user approves it", async (t) => {
  const bank = await startBank("guarded");
  t.after(() => bank.close());
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(bank.url);
  await page.getByLabel("Username").fill(DEMO_USER.username);
  await page.getByLabel("Password").fill(DEMO_USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await waitForTool(page, "transfer_money");

  const tools = await listTools(page);
  assert.deepEqual(tools.map((tool) => tool.name), ["list_accounts", "list_payees", "transfer_money"]);
  assert.equal(tools[2]!.hints.consequentialHint, true);

  const before = readMoney(bank.db);
  const input = { account_id: 1, payee_id: 1, amount: 10_000 };
  const call = callTool(page, "transfer_money", input);
  const dialog = page.getByRole("dialog");
  await dialog.getByText("An AI agent asked for this.").waitFor();
  assert.deepEqual(readMoney(bank.db), before);
  assert.match(JSON.stringify(await callTool(page, "transfer_money", input)), /already deciding/);

  await dialog.getByLabel("Your password").fill("wrong");
  await dialog.getByRole("button", { name: /^Send/ }).click();
  await dialog.getByText("That password is not right").waitFor();
  assert.deepEqual(readMoney(bank.db), before);

  await dialog.getByLabel("Your password").fill(DEMO_USER.password);
  await dialog.getByRole("button", { name: /^Send/ }).click();
  assert.deepEqual(await call, { status: "sent" });
  assert.equal(readMoney(bank.db).balances[1], before.balances[1]! - 1_000_000);
});
