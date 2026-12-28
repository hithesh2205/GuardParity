import assert from "node:assert/strict";
import { test } from "node:test";
import { callTool, listTools, waitForTool } from "../src/adapter/webmcp.ts";
import { launchChrome } from "../src/detector/browser.ts";
import { startBank } from "../apps/minibank/server/start.ts";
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
  assert.deepEqual(tools.map((tool) => tool.name), ["change_email", "close_passbook", "list_accounts", "list_payees", "transfer_money"]);
  assert.equal(tools.at(-1)!.hints.consequentialHint, true);

  const balance = () => bank.db.prepare("SELECT balance_paise FROM accounts WHERE id = 1").get()!.balance_paise as number;
  const before = balance();
  const input = { account_id: 1, payee_id: 1, amount: 10_000 };
  const call = callTool(page, "transfer_money", input);
  const dialog = page.getByRole("dialog");
  await dialog.getByText("An AI agent asked for this.").waitFor();
  assert.equal(balance(), before);
  assert.match(JSON.stringify(await callTool(page, "transfer_money", input)), /already deciding/);

  await dialog.getByLabel("Your password").fill("wrong");
  await dialog.getByRole("button", { name: /^Send/ }).click();
  await dialog.getByText("That password is not right").waitFor();
  assert.equal(balance(), before);

  await dialog.getByLabel("Your password").fill(DEMO_USER.password);
  await dialog.getByRole("button", { name: /^Send/ }).click();
  assert.deepEqual(await call, { status: "done" });
  assert.equal(balance(), before - 1_000_000);
});
