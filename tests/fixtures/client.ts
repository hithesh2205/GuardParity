import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { DEMO_USER } from "../../apps/minibank/server/db.ts";
import { startBank } from "../../apps/minibank/server/start.ts";
import type { Variant } from "../../apps/minibank/variants.ts";
import type { ApprovalEvent } from "../../src/approval/index.ts";

/** A running bank and a way to talk to its server without a browser. */
export async function setup(t: TestContext, variant: Variant) {
  const events: ApprovalEvent[] = [];
  const bank = await startBank(variant, { onEvent: (event) => events.push(event) });
  t.after(() => bank.close());
  const send = async (method: string, path: string, body?: unknown, cookie = "", headers: Record<string, string> = {}) => {
    const response = await fetch(`${bank.url}/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", cookie, ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
  };
  const signIn = async ({ username, password }: { username: string; password: string } = DEMO_USER) => {
    const { status, headers } = await send("POST", "/session", { username, password });
    assert.equal(status, 201);
    return headers.get("set-cookie")!.split(";")[0]!;
  };
  const money = () => {
    const accounts = bank.db.prepare("SELECT id, balance_paise FROM accounts ORDER BY id").all() as Array<{ id: number; balance_paise: number }>;
    const { entries } = bank.db.prepare("SELECT COUNT(*) AS entries FROM entries").get() as { entries: number };
    return { balances: Object.fromEntries(accounts.map((account) => [account.id, account.balance_paise])) as Record<number, number>, entries };
  };
  return { ...bank, events, send, signIn, money, start: money() };
}
