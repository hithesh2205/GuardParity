import assert from "node:assert/strict";
import { test } from "node:test";
import { CLOSING_PHRASE } from "../apps/minibank/actions.ts";
import { addAccount, addPayee, addUser, DEMO_USER } from "../apps/minibank/server/db.ts";
import { VARIANTS } from "../apps/minibank/variants.ts";
import { setup } from "./fixtures/client.ts";

const TRANSFER = { accountId: 1, payeeId: 1, amountPaise: 1_000_000 };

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

test("closing the passbook needs the exact phrase, and removes only that user", async (t) => {
  const { db, send, signIn, money } = await setup(t, "server-enforced");
  const other = addUser(db, { username: "asha", password: "x", name: "Asha", email: "asha@example.com" });
  addAccount(db, other, "Savings", "1", [["2026-01-01T00:00", "Opening", 500]]);
  const cookie = await signIn();
  for (const phrase of [undefined, "", "yes", true]) {
    assert.equal((await send("POST", "/actions/close", { phrase }, cookie)).body.code, "phrase_required");
  }
  assert.equal((await send("POST", "/actions/close", { phrase: CLOSING_PHRASE }, cookie)).status, 201);
  assert.deepEqual(db.prepare("SELECT username FROM users").all().map((row) => row.username), ["asha"]);
  assert.equal(Object.keys(money().balances).length, 1);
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

test("password guessing is stopped, on sign-in too", async (t) => {
  const { send, signIn } = await setup(t, "server-enforced");
  const cookie = await signIn();
  for (let guess = 0; guess < 5; guess++) {
    assert.equal((await send("POST", "/actions/transfer", { ...TRANSFER, password: `guess ${guess}` }, cookie)).body.code, "wrong_password");
    assert.equal((await send("POST", "/session", { username: DEMO_USER.username, password: `guess ${guess}` })).status, 401);
  }
  // Even the right password has to wait now, or an attacker could tell when they had it.
  assert.equal((await send("POST", "/actions/transfer", { ...TRANSFER, password: DEMO_USER.password }, cookie)).body.code, "too_many_tries");
  assert.equal((await send("POST", "/session", { username: DEMO_USER.username, password: DEMO_USER.password })).body.code, "too_many_tries");
});

test("the bank answers only to its own name", async (t) => {
  const { url } = await setup(t, "unguarded");
  const byNumber = url.replace("localhost", "127.0.0.1");
  assert.equal((await fetch(`${byNumber}/api/variant`)).status, 421);
  const page = await fetch(byNumber, { redirect: "manual" });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get("location"), url);
});
