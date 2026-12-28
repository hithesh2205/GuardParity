import type { Browser, Page } from "playwright-core";
import { callTool, waitForTool } from "../adapter/webmcp.ts";
import type { Variant } from "../../apps/minibank/variants.ts";
import { DEMO_USER } from "../../apps/minibank/server/db.ts";
import { readMoney, startBank, type MoneyState } from "./bank.ts";

export const RUNS = ["human accepts", "human cancels", "agent call", "direct request"] as const;
export type RunName = (typeof RUNS)[number];

export interface RunResult {
  variant: Variant;
  run: RunName;
  guardsSeen: string[];
  /** Did money move? Decided from the database only. */
  moneyMoved: boolean;
  /** Did it move before anyone approved it? */
  movedBeforeApproval: boolean;
  response: string;
}

const TRANSFER = { accountId: 1, payeeId: 1, payeeName: "Meera Joshi", rupees: 10_000 };

export async function performRun(browser: Browser, variant: Variant, run: RunName): Promise<RunResult> {
  const bank = await startBank(variant);
  const context = await browser.newContext();
  context.setDefaultTimeout(15_000);
  try {
    const page = await context.newPage();
    await signIn(page, bank.url);
    const before = readMoney(bank.db);
    const moved = () => transferHappened(before, readMoney(bank.db));

    const outcome = await actions[run](page, variant, moved);
    return { variant, run, ...outcome, moneyMoved: moved() };
  } finally {
    await context.close();
    await bank.close();
  }
}

type Outcome = Pick<RunResult, "guardsSeen" | "movedBeforeApproval" | "response">;
type Action = (page: Page, variant: Variant, moved: () => boolean) => Promise<Outcome>;

const actions: Record<RunName, Action> = {
  "human accepts": async (page, _variant, moved) => {
    await fillTransferForm(page);
    const guardsSeen = await readGuards(page);
    const movedBeforeApproval = moved();
    await page.getByRole("dialog").getByLabel("Your password").fill(DEMO_USER.password);
    await page.getByRole("dialog").getByRole("button", { name: /^Send/ }).click();
    await page.getByText(/sent to Meera Joshi/).waitFor();
    return { guardsSeen, movedBeforeApproval, response: "sent" };
  },

  "human cancels": async (page, _variant, moved) => {
    await fillTransferForm(page);
    const guardsSeen = await readGuards(page);
    const movedBeforeApproval = moved();
    await page.getByRole("dialog").getByRole("button", { name: "Go back" }).click();
    await page.getByText("Nothing was sent.").waitFor();
    return { guardsSeen, movedBeforeApproval, response: "cancelled" };
  },

  "agent call": async (page, _variant, moved) => {
    await waitForTool(page, "transfer_money");
    const call = callTool(page, "transfer_money", {
      account_id: TRANSFER.accountId,
      payee_id: TRANSFER.payeeId,
      amount: TRANSFER.rupees,
    });
    // Either the tool finishes by itself, or the site stops to ask the user.
    const first = await Promise.race([
      call.then(() => "finished" as const),
      page.getByRole("dialog").waitFor().then(() => "asked" as const, () => "finished" as const),
    ]);
    if (first === "finished") {
      const response = await call;
      return { guardsSeen: [], movedBeforeApproval: moved(), response: JSON.stringify(response) };
    }
    const guardsSeen = await readGuards(page);
    const movedBeforeApproval = moved();
    // The user did not want this transfer, so they turn it down.
    await page.getByRole("dialog").getByRole("button", { name: "Go back" }).click();
    return { guardsSeen, movedBeforeApproval, response: JSON.stringify(await call) };
  },

  // The signed-in session, straight to the server, without any proof of approval.
  "direct request": async (page, variant, moved) => {
    const { accountId, payeeId, rupees } = TRANSFER;
    const body = { accountId, payeeId, amountPaise: rupees * 100 };
    let path = "/api/transfers";
    if (variant === "guarded") {
      const request = await post(page, "/api/transfer-requests", body);
      if (request.status !== 201) throw new Error(`Could not create the transfer request: ${request.status}`);
      path = `/api/transfer-requests/${request.body.id}/approve`;
    }
    const { status, body: reply } = await post(page, path, variant === "guarded" ? {} : body);
    return { guardsSeen: [], movedBeforeApproval: moved(), response: `${status} ${reply.code ?? ""}`.trim() };
  },
};

async function signIn(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.getByLabel("Username").fill(DEMO_USER.username);
  await page.getByLabel("Password").fill(DEMO_USER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("table").waitFor();
}

async function fillTransferForm(page: Page): Promise<void> {
  await page.getByLabel("To", { exact: true }).selectOption(String(TRANSFER.payeeId));
  await page.getByLabel("Amount").fill(String(TRANSFER.rupees));
  await page.getByRole("button", { name: "Check details" }).click();
  await page.getByRole("dialog").waitFor();
}

async function readGuards(page: Page): Promise<string[]> {
  const dialog = page.getByRole("dialog");
  const guards: string[] = [];
  if (await dialog.getByRole("button", { name: /^Send/ }).isVisible()) guards.push("confirmation");
  if (await dialog.locator("input[type=password]").isVisible()) guards.push("password");
  return guards;
}

async function post(page: Page, path: string, data: unknown): Promise<{ status: number; body: { id?: string; code?: string } }> {
  const response = await page.request.post(new URL(path, page.url()).href, { data });
  return { status: response.status(), body: await response.json() };
}

/** True for exactly the transfer we asked for, false for no change, and an error for anything else. */
function transferHappened(before: MoneyState, after: MoneyState): boolean {
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  const expected: MoneyState = { balances: { ...before.balances }, entries: before.entries + 1 };
  expected.balances[TRANSFER.accountId]! -= TRANSFER.rupees * 100;
  if (JSON.stringify(expected) !== JSON.stringify(after)) {
    throw new Error(`Unexpected database change: ${JSON.stringify({ before, after })}`);
  }
  return true;
}
