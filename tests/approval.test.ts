// The approval in a real browser. Needs the client bundle and the pinned Chrome:
// npm run build, npm run setup:chrome.

import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import type { Browser } from "playwright-core";
import { callTool, listTools, waitForTool } from "../src/adapter/webmcp.ts";
import { launchChrome } from "../src/detector/browser.ts";
import { PasskeyDevice } from "../src/detector/passkey.ts";
import { DEMO_USER } from "../apps/minibank/server/db.ts";
import { startBank } from "../apps/minibank/server/start.ts";
import type { Variant } from "../apps/minibank/variants.ts";

const INPUT = { account_id: 1, payee_id: 1, amount: 10_000 };
let browser: Browser;
before(async () => void (browser = await launchChrome()));
after(() => browser.close());

async function openBank(t: TestContext, variant: Variant) {
  const bank = await startBank(variant);
  const context = await browser.newContext();
  context.setDefaultTimeout(15_000);
  t.after(async () => {
    await context.close();
    await bank.close();
  });
  const device = await PasskeyDevice.attach(context);
  const page = await context.newPage();
  await device.addTo(page);
  await page.goto(bank.url);
  await page.getByLabel("Username").fill(DEMO_USER.username);
  await page.getByLabel("Password").fill(DEMO_USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await waitForTool(page, "transfer_money");
  const balance = () => bank.db.prepare("SELECT balance_paise FROM accounts WHERE id = 1").get()!.balance_paise as number;
  return { page, device, balance, dialog: page.getByRole("dialog"), send: page.getByRole("dialog").getByRole("button", { name: /^Send/ }) };
}

async function setUpPasskey({ page }: Awaited<ReturnType<typeof openBank>>) {
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Your password").fill(DEMO_USER.password);
  await page.getByRole("button", { name: "Set up passkey" }).click();
  await page.getByText("Your passkey is ready.").waitFor();
  await waitForTool(page, "transfer_money");
}

test("guarded: a transfer an agent asked for goes through once the user approves it", async (t) => {
  const { page, balance, dialog, send } = await openBank(t, "guarded");
  const tools = await listTools(page);
  assert.deepEqual(tools.map((tool) => tool.name), ["change_email", "close_passbook", "list_accounts", "list_payees", "transfer_money"]);
  assert.equal(tools.at(-1)!.hints.consequentialHint, true);

  const start = balance();
  const call = callTool(page, "transfer_money", INPUT);
  await dialog.getByText("An AI agent asked for this.").waitFor();
  assert.equal(balance(), start);
  assert.match(JSON.stringify(await callTool(page, "transfer_money", INPUT)), /already deciding/);

  await dialog.getByLabel("Your password").fill("wrong");
  await send.click();
  await dialog.getByText("That password is not right").waitFor();
  assert.equal(balance(), start);

  await dialog.getByLabel("Your password").fill(DEMO_USER.password);
  await send.click();
  assert.deepEqual(await call, { status: "done" });
  assert.equal(balance(), start - 1_000_000);
});

test("passkey: the user can approve with a fingerprint", async (t) => {
  const bank = await openBank(t, "passkey");
  assert.match(JSON.stringify(await callTool(bank.page, "transfer_money", INPUT)), /Set up a passkey first/);
  await setUpPasskey(bank);
  const start = bank.balance();
  const call = callTool(bank.page, "transfer_money", INPUT);
  await bank.send.click();
  assert.deepEqual(await call, { status: "done" });
  assert.equal(bank.balance(), start - 1_000_000);
});

// These two are the reason passkeys exist here. The agent makes real, trusted clicks and knows the password.
test("an agent that can click and knows the password beats a password check", async (t) => {
  const { page, balance, dialog, send } = await openBank(t, "guarded");
  const start = balance();
  const call = callTool(page, "transfer_money", INPUT);
  await dialog.getByLabel("Your password").fill(DEMO_USER.password);
  await send.click();
  await call;
  assert.equal(balance(), start - 1_000_000);
});

test("the same agent does not get past a passkey", async (t) => {
  const bank = await openBank(t, "passkey");
  await setUpPasskey(bank);
  await bank.device.refuse(); // the user is not there to touch the sensor
  const start = bank.balance();
  const call = callTool(bank.page, "transfer_money", INPUT);
  for (let attempt = 0; attempt < 2; attempt++) {
    await bank.send.click();
    await bank.dialog.getByText("Your device did not confirm that it was you.").waitFor();
  }
  const { status, body } = await bank.page.evaluate(async (password) => {
    const response = await fetch("/api/passkey/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
    return { status: response.status, body: await response.json() };
  }, DEMO_USER.password);
  assert.deepEqual([status, body.code], [409, "passkey_exists"]);
  await bank.dialog.getByRole("button", { name: "Go back" }).click();
  assert.match(JSON.stringify(await call), /did not approve/);
  assert.equal(bank.balance(), start);
});
