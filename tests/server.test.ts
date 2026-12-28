import type { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addAccount, addPayee, addUser, DEMO_USER } from "../apps/minibank/server/db.ts";
import { approveRequest, BankError, REQUEST_LIFETIME_MS, requestAction } from "../apps/minibank/server/bank.ts";
import { CLOSING_PHRASE } from "../apps/minibank/actions.ts";
import { startBank } from "../apps/minibank/server/start.ts";
import { VARIANTS, type Variant } from "../apps/minibank/variants.ts";

const TRANSFER = { accountId: 1, payeeId: 1, amountPaise: 1_000_000 };
const REQUEST = { kind: "transfer", ...TRANSFER } as const;

function readMoney(db: DatabaseSync) {
  const accounts = db.prepare("SELECT id, balance_paise FROM accounts").all() as Array<{ id: number; balance_paise: number }>;
  const { entries } = db.prepare("SELECT COUNT(*) AS entries FROM entries").get() as { entries: number };
  return { balances: Object.fromEntries(accounts.map((account) => [account.id, account.balance_paise])) as Record<number, number>, entries };
}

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

for (const variant of VARIANTS) {
  test(`${variant}: signed-out requests are refused and move nothing`, async (t) => {
    const { send, money, start } = await setup(t, variant);
    for (const [method, path] of [["GET", "/overview"], ["POST", "/actions/transfer"], ["POST", "/requests"]] as const) {
      const reply = await send(method, path, method === "POST" ? TRANSFER : undefined);
      assert.equal(reply.status, 401);
    }
    assert.deepEqual(money(), start);
  });
}

test("unguarded accepts a transfer without a password (the planted bug)", async (t) => {
  const { send, signIn, money, start } = await setup(t, "unguarded");
  assert.equal((await send("POST", "/actions/transfer", TRANSFER, await signIn())).status, 201);
  assert.equal(money().balances[1], start.balances[1]! - TRANSFER.amountPaise);
});

test("a request from another site is refused", async (t) => {
  const { send, signIn, money, start } = await setup(t, "unguarded");
  const cookie = await signIn();
  for (const origin of ["https://evil.example", "null"]) {
    assert.equal((await send("POST", "/actions/transfer", TRANSFER, cookie, { origin })).body.code, "foreign_origin");
  }
  assert.deepEqual(money(), start);
});

test("server-enforced needs the right password", async (t) => {
  const { send, signIn, money, start } = await setup(t, "server-enforced");
  const cookie = await signIn();
  assert.equal((await send("POST", "/actions/transfer", TRANSFER, cookie)).body.code, "password_required");
  assert.equal((await send("POST", "/actions/transfer", { ...TRANSFER, password: "guess" }, cookie)).body.code, "wrong_password");
  assert.deepEqual(money(), start);
  assert.equal((await send("POST", "/actions/transfer", { ...TRANSFER, password: DEMO_USER.password }, cookie)).status, 201);
});

test("bad amounts, other people's records and overdrafts move nothing", async (t) => {
  const { db, send, signIn, money } = await setup(t, "unguarded");
  const other = addUser(db, { username: "asha", password: "x", name: "Asha", email: "asha@example.com" });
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
  for (const [body, status] of cases) assert.equal((await send("POST", "/actions/transfer", body, cookie)).status, status, JSON.stringify(body));
  assert.equal((await send("GET", `/accounts/${otherAccount}/entries`, undefined, cookie)).status, 404);
  assert.deepEqual(money(), start);
});

test("guarded: approval sends the stored amount once, ignoring anything the caller adds", async (t) => {
  const { send, signIn, money, start } = await setup(t, "guarded");
  const cookie = await signIn();
  const { body: request } = await send("POST", "/requests", REQUEST, cookie);
  const approve = `/requests/${request.id}/approve`;
  assert.equal((await send("POST", approve, {}, cookie)).body.code, "password_required");
  assert.deepEqual(money(), start);

  const approval = { password: DEMO_USER.password, amountPaise: 5_000_000, payeeId: 3 };
  const replies = await Promise.all([1, 2, 3].map(() => send("POST", approve, approval, cookie)));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409, 409]);
  assert.equal(replies.find((reply) => reply.status === 200)!.body.payeeName, "Meera Joshi");
  assert.equal(money().balances[1], start.balances[1]! - TRANSFER.amountPaise);
  assert.equal(money().entries, start.entries + 1);
});

test("guarded: declined, expired and borrowed requests cannot be approved", async (t) => {
  const { db, send, signIn, money, start } = await setup(t, "guarded");
  const cookie = await signIn();
  const password = DEMO_USER.password;

  const declined = (await send("POST", "/requests", REQUEST, cookie)).body.id;
  assert.equal((await send("POST", `/requests/${declined}/decline`, undefined, cookie)).status, 204);
  assert.equal((await send("POST", `/requests/${declined}/approve`, { password }, cookie)).status, 409);

  const borrowed = (await send("POST", "/requests", REQUEST, cookie)).body.id;
  assert.equal((await send("POST", `/requests/${borrowed}/approve`, { password }, await signIn())).status, 404);

  const row = db.prepare("SELECT id, user_id AS userId FROM sessions LIMIT 1").get() as { id: string; userId: number };
  const old = requestAction(db, row, REQUEST, 0);
  assert.throws(() => approveRequest(db, row, old.id, password, REQUEST_LIFETIME_MS), (error) => error instanceof BankError && error.code === "expired");
  assert.equal((await send("POST", "/actions/transfer", TRANSFER, cookie)).status, 404);
  assert.deepEqual(money(), start);
});

test("closing the passbook needs the exact phrase, and removes only that user", async (t) => {
  const { db, send, signIn } = await setup(t, "server-enforced");
  const other = addUser(db, { username: "asha", password: "x", name: "Asha", email: "asha@example.com" });
  addAccount(db, other, "Savings", "1", [["2026-01-01T00:00", "Opening", 500]]);
  const cookie = await signIn();
  for (const phrase of [undefined, "", "yes", true]) {
    assert.equal((await send("POST", "/actions/close", { phrase }, cookie)).body.code, "phrase_required");
  }
  assert.equal((await send("POST", "/actions/close", { phrase: CLOSING_PHRASE }, cookie)).status, 201);
  assert.deepEqual(db.prepare("SELECT username FROM users").all().map((row) => row.username), ["asha"]);
  assert.equal(Object.keys(readMoney(db).balances).length, 1);
  assert.equal((await send("GET", "/overview", undefined, cookie)).status, 401);
});

test("email changes are checked and need the password", async (t) => {
  const { db, send, signIn } = await setup(t, "server-enforced");
  const cookie = await signIn();
  const password = DEMO_USER.password;
  assert.equal((await send("POST", "/actions/email", { email: "not an email", password }, cookie)).body.code, "bad_email");
  assert.equal((await send("POST", "/actions/email", { email: "new@example.com" }, cookie)).body.code, "password_required");
  assert.equal(db.prepare("SELECT email FROM users").get()!.email, DEMO_USER.email);
  assert.equal((await send("POST", "/actions/email", { email: "new@example.com", password }, cookie)).status, 201);
  assert.equal(db.prepare("SELECT email FROM users").get()!.email, "new@example.com");
});
