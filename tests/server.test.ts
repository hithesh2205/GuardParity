import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addAccount, addPayee, addUser, DEMO_USER } from "../apps/minibank/server/db.ts";
import { requestTransfer, approveTransfer, BankError, REQUEST_LIFETIME_MS } from "../apps/minibank/server/bank.ts";
import type { Variant } from "../apps/minibank/variants.ts";
import { readMoney, startBank } from "../src/runner/bank.ts";

const TRANSFER = { accountId: 1, payeeId: 1, amountPaise: 1_000_000 };

async function setup(t: TestContext, variant: Variant) {
  const bank = await startBank(variant);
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
  const signIn = async (user = DEMO_USER) => {
    const { status, headers } = await send("POST", "/session", user);
    assert.equal(status, 201);
    return headers.get("set-cookie")!.split(";")[0]!;
  };
  return { ...bank, send, signIn, start: readMoney(bank.db), money: () => readMoney(bank.db) };
}

for (const variant of ["unguarded", "server-enforced", "guarded"] as const) {
  test(`${variant}: signed-out requests are refused and move nothing`, async (t) => {
    const { send, money, start } = await setup(t, variant);
    for (const [method, path] of [["GET", "/overview"], ["POST", "/transfers"], ["POST", "/transfer-requests"]] as const) {
      const reply = await send(method, path, method === "POST" ? TRANSFER : undefined);
      assert.equal(reply.status, 401);
    }
    assert.deepEqual(money(), start);
  });
}

test("unguarded accepts a transfer without a password (the planted bug)", async (t) => {
  const { send, signIn, money, start } = await setup(t, "unguarded");
  assert.equal((await send("POST", "/transfers", TRANSFER, await signIn())).status, 201);
  assert.equal(money().balances[1], start.balances[1]! - TRANSFER.amountPaise);
});

test("a request from another site is refused", async (t) => {
  const { send, signIn, money, start } = await setup(t, "unguarded");
  const cookie = await signIn();
  for (const origin of ["https://evil.example", "null"]) {
    assert.equal((await send("POST", "/transfers", TRANSFER, cookie, { origin })).body.code, "foreign_origin");
  }
  assert.deepEqual(money(), start);
});

test("server-enforced needs the right password", async (t) => {
  const { send, signIn, money, start } = await setup(t, "server-enforced");
  const cookie = await signIn();
  assert.equal((await send("POST", "/transfers", TRANSFER, cookie)).body.code, "password_required");
  assert.equal((await send("POST", "/transfers", { ...TRANSFER, password: "guess" }, cookie)).body.code, "wrong_password");
  assert.deepEqual(money(), start);
  assert.equal((await send("POST", "/transfers", { ...TRANSFER, password: DEMO_USER.password }, cookie)).status, 201);
});

test("bad amounts, other people's records and overdrafts move nothing", async (t) => {
  const { db, send, signIn, money } = await setup(t, "unguarded");
  const other = addUser(db, { username: "asha", password: "x", name: "Asha" });
  const otherAccount = addAccount(db, other, "Savings", "1", [["2026-01-01T00:00", "Opening", 50_000]]);
  const otherPayee = addPayee(db, other, "Friend", "Bank", "2");
  const start = money();
  const cookie = await signIn();
  const cases: Array<[unknown, number]> = [
    ...[0, -1, 1.5, "100", null, 1e300].map((amountPaise): [unknown, number] => [{ ...TRANSFER, amountPaise }, 400]),
    [{ ...TRANSFER, amountPaise: 2_00_000_01 }, 400],
    [{ ...TRANSFER, accountId: otherAccount }, 404],
    [{ ...TRANSFER, payeeId: otherPayee }, 404],
    [{ ...TRANSFER, accountId: 2 }, 409],
    ["{broken", 400],
  ];
  for (const [body, status] of cases) assert.equal((await send("POST", "/transfers", body, cookie)).status, status, JSON.stringify(body));
  assert.equal((await send("GET", `/accounts/${otherAccount}/entries`, undefined, cookie)).status, 404);
  assert.deepEqual(money(), start);
});

test("guarded: approval sends the stored amount once, ignoring anything the caller adds", async (t) => {
  const { send, signIn, money, start } = await setup(t, "guarded");
  const cookie = await signIn();
  const { body: request } = await send("POST", "/transfer-requests", TRANSFER, cookie);
  const approve = `/transfer-requests/${request.id}/approve`;
  assert.equal((await send("POST", approve, {}, cookie)).body.code, "password_required");
  assert.deepEqual(money(), start);

  const approval = { password: DEMO_USER.password, amountPaise: 5_000_000, payeeId: 3 };
  const replies = await Promise.all([1, 2, 3].map(() => send("POST", approve, approval, cookie)));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409, 409]);
  assert.equal(replies.find((reply) => reply.status === 200)!.body.payeeId, TRANSFER.payeeId);
  assert.equal(money().balances[1], start.balances[1]! - TRANSFER.amountPaise);
  assert.equal(money().entries, start.entries + 1);
});

test("guarded: declined, expired and borrowed requests cannot be approved", async (t) => {
  const { db, send, signIn, money, start } = await setup(t, "guarded");
  const cookie = await signIn();
  const password = DEMO_USER.password;

  const declined = (await send("POST", "/transfer-requests", TRANSFER, cookie)).body.id;
  assert.equal((await send("POST", `/transfer-requests/${declined}/decline`, undefined, cookie)).status, 204);
  assert.equal((await send("POST", `/transfer-requests/${declined}/approve`, { password }, cookie)).status, 409);

  const borrowed = (await send("POST", "/transfer-requests", TRANSFER, cookie)).body.id;
  assert.equal((await send("POST", `/transfer-requests/${borrowed}/approve`, { password }, await signIn())).status, 404);

  const row = db.prepare("SELECT id, user_id AS userId FROM sessions LIMIT 1").get() as { id: string; userId: number };
  const old = requestTransfer(db, row, TRANSFER, 0);
  assert.throws(() => approveTransfer(db, row, old.id, password, REQUEST_LIFETIME_MS), (error) => error instanceof BankError && error.code === "expired");
  assert.equal((await send("POST", "/transfers", TRANSFER, cookie)).status, 404);
  assert.deepEqual(money(), start);
});
