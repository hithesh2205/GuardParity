// Attacks on our own defence. Each one starts from a working approval and tries
// to get something done that the user did not agree to.

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { addPayee, addUser, DEMO_USER } from "../apps/minibank/server/db.ts";
import { ApprovalError, createApprovals, sqliteStore, type ActionDefinition } from "../src/approval/index.ts";
import { TestAuthenticator } from "./fixtures/authenticator.ts";
import { setup } from "./fixtures/client.ts";

const TRANSFER = { kind: "transfer", accountId: 1, payeeId: 1, amountPaise: 10_000 };
const password = DEMO_USER.password;

/** The passkey build, with Ravi signed in and a passkey set up. */
async function withPasskey(t: TestContext) {
  const bank = await setup(t, "passkey");
  const cookie = await bank.signIn();
  const device = new TestAuthenticator(bank.url);
  const post = (path: string, body?: unknown, as = cookie) => bank.send("POST", path, body, as);
  const { body: options } = await post("/passkey/start", { password });
  assert.equal((await post("/passkey/finish", device.create(options))).status, 201);

  const ask = async (action: object = TRANSFER, as = cookie) => {
    const { status, body } = await post("/requests", action, as);
    assert.equal(status, 201, JSON.stringify(body));
    return body as { id: string; passkey: { challenge: string }; facts: Record<string, unknown> };
  };
  const approve = (id: string, passkey?: unknown, extra: object = {}, as = cookie) => post(`/requests/${id}/approve`, { passkey, ...extra }, as);
  return { ...bank, cookie, device, post, ask, approve };
}

test("normal use: the right fingerprint sends the right amount", async (t) => {
  const { ask, approve, device, money, start, events } = await withPasskey(t);
  const request = await ask();
  assert.deepEqual(money(), start);
  assert.equal((await approve(request.id, device.sign(request.passkey))).status, 200);
  assert.equal(money().balances[1], start.balances[1]! - 10_000);
  assert.deepEqual(events.map((event) => event.event), ["passkey added", "requested", "done"]);
});

test("changing the amount or payee while approving has no effect", async (t) => {
  const { ask, approve, device, money, start } = await withPasskey(t);
  const request = await ask();
  const reply = await approve(request.id, device.sign(request.passkey), { amountPaise: 1_000_000, payeeId: 3, input: { amountPaise: 1_000_000 }, kind: "close" });
  assert.equal(reply.body.payeeName, "Meera Joshi");
  assert.equal(money().balances[1], start.balances[1]! - 10_000);
});

test("a signature for ₹100 does not approve ₹10,000", async (t) => {
  const { ask, approve, device, money, start } = await withPasskey(t);
  const small = await ask();
  const large = await ask({ ...TRANSFER, amountPaise: 1_000_000 });
  assert.equal((await approve(large.id, device.sign(small.passkey))).body.code, "passkey_rejected");
  assert.deepEqual(money(), start);
});

test("editing the stored request breaks the signature", async (t) => {
  const { ask, approve, device, db, money, start } = await withPasskey(t);
  for (const edit of [
    `UPDATE approvals SET input = replace(input, '10000', '1000000'), facts = replace(facts, '10000', '1000000') WHERE id = ?`,
    `UPDATE approvals SET expires_at = expires_at + 60000 WHERE id = ?`,
    `UPDATE approvals SET kind = 'close', input = '{"kind":"close"}', facts = '{"kind":"close","accounts":2,"totalPaise":10036775}' WHERE id = ?`,
  ]) {
    const request = await ask();
    const signature = device.sign(request.passkey);
    assert.equal(db.prepare(edit).run(request.id).changes, 1);
    assert.equal((await approve(request.id, signature)).body.code, "passkey_rejected");
    db.prepare("DELETE FROM approvals").run();
  }
  assert.deepEqual(money(), start);
});

test("an approval works once, even when sent many times at the same moment", async (t) => {
  const { ask, approve, device, money, start } = await withPasskey(t);
  const request = await ask();
  // Two valid signatures from the same device, sent together over and over.
  const signatures = [device.sign(request.passkey), device.sign(request.passkey)];
  const replies = await Promise.all(Array.from({ length: 20 }, (_, index) => approve(request.id, signatures[index % 2])));
  assert.equal(replies.filter((reply) => reply.status === 200).length, 1);
  assert.equal((await approve(request.id, device.sign(request.passkey))).body.code, "not_waiting");
  assert.equal(money().balances[1], start.balances[1]! - 10_000);
  assert.equal(money().entries, start.entries + 1);
});

test("a request belongs to one session and one user", async (t) => {
  const { ask, approve, device, db, url, signIn, post, money, start } = await withPasskey(t);
  const request = await ask();
  const signature = device.sign(request.passkey);
  const sameUserElsewhere = await signIn();
  addUser(db, { username: "asha", password: "other-user-1", name: "Asha", email: "asha@example.com" });
  const asha = await signIn({ username: "asha", password: "other-user-1" });
  for (const cookie of [sameUserElsewhere, asha]) {
    assert.equal((await approve(request.id, signature, {}, cookie)).body.code, "not_waiting");
    assert.equal((await post(`/requests/${request.id}/decline`, {}, cookie)).body.code, "not_waiting");
  }
  // Asha's own valid passkey cannot approve Ravi's request either.
  const ashasDevice = new TestAuthenticator(url);
  const { body: options } = await post("/passkey/start", { password: "other-user-1" }, asha);
  assert.equal((await post("/passkey/finish", ashasDevice.create(options), asha)).status, 201);
  assert.equal((await approve(request.id, ashasDevice.sign(request.passkey))).body.code, "passkey_rejected");
  assert.deepEqual(money(), start);
});

test("a passkey answer must come from the user, on this site, for this request", async (t) => {
  const { ask, approve, device, money, start } = await withPasskey(t);
  const request = await ask();
  const lies = {
    "no fingerprint, face or PIN": { userVerified: false },
    "signed on a phishing page": { origin: "http://localhost.evil.example" },
    "signed for another site": { siteId: "evil.example" },
    "another challenge": { challenge: "AAAA" },
  };
  for (const [name, lie] of Object.entries(lies)) {
    assert.equal((await approve(request.id, device.sign(request.passkey, lie))).body.code, "passkey_rejected", name);
  }
  const stranger = new TestAuthenticator("http://localhost");
  assert.equal((await approve(request.id, stranger.sign(request.passkey))).body.code, "passkey_rejected");
  const signature = device.sign(request.passkey);
  const broken = { ...signature, response: { ...signature.response, signature: signature.response.signature.replace(/.{4}$/, "AAAA") } };
  assert.equal((await approve(request.id, broken)).body.code, "passkey_rejected");
  assert.deepEqual(money(), start);
});

test("a copied device is noticed after the real one was used", async (t) => {
  const { ask, approve, device, money, start } = await withPasskey(t);
  const first = await ask();
  assert.equal((await approve(first.id, device.sign(first.passkey, { counter: 9 }))).status, 200);
  const second = await ask();
  assert.equal((await approve(second.id, device.sign(second.passkey, { counter: 9 }))).body.code, "passkey_rejected");
  assert.equal(money().balances[1], start.balances[1]! - 10_000);
});

test("nothing else is accepted in place of a passkey", async (t) => {
  const { ask, post, money, start } = await withPasskey(t);
  const { id } = await ask();
  for (const proof of [undefined, {}, [], { password }, { confirmed: true }, { passkey: true }, { passkey: "yes" }, { passkey: { id: 5 } }, { passkey: {} }, { passkey: null }]) {
    assert.equal((await post(`/requests/${id}/approve`, proof)).status, 403, JSON.stringify(proof));
  }
  assert.equal((await post("/actions/transfer", TRANSFER)).status, 404);
  assert.deepEqual(money(), start);
});

test("an agent that knows the password cannot add its own passkey", async (t) => {
  const { post, url, db } = await withPasskey(t);
  assert.equal((await post("/passkey/start", { password })).body.code, "passkey_exists");
  assert.equal((await post("/passkey/finish", new TestAuthenticator(url).create({ challenge: "AAAA" }))).body.code, "setup_expired");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM passkeys").get()!.count, 1);
});

test("two devices racing to be the first passkey: only one gets in", async (t) => {
  const { send, signIn, url, db } = await setup(t, "passkey");
  const cookies = await Promise.all([signIn(), signIn()]);
  assert.equal((await send("POST", "/passkey/start", { password: "wrong" }, cookies[0])).body.code, "wrong_password");
  const setups = await Promise.all(cookies.map((cookie) => send("POST", "/passkey/start", { password }, cookie)));
  const replies = await Promise.all(cookies.map((cookie, index) => send("POST", "/passkey/finish", new TestAuthenticator(url).create(setups[index]!.body), cookie)));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM passkeys").get()!.count, 1);
});

test("a payee edited after the user read the details cancels the approval", async (t) => {
  const { ask, approve, device, db, money, start } = await withPasskey(t);
  const request = await ask();
  db.prepare("UPDATE payees SET number = '6666 6666 6666' WHERE id = 1").run();
  assert.equal((await approve(request.id, device.sign(request.passkey))).body.code, "details_changed");
  assert.equal((await approve(request.id, device.sign(request.passkey))).body.code, "not_waiting");
  assert.deepEqual(money(), start);
});

test("hidden characters cannot disguise a payee", async (t) => {
  const { ask, db } = await withPasskey(t);
  const payeeId = addPayee(db, 1, "Me\u200Bera \u202EihsoJ\u202C\n", "Bank", "1");
  assert.equal((await ask({ ...TRANSFER, payeeId })).facts.payeeName, "Meera ihsoJ");
});

test("an agent cannot bury the user in requests", async (t) => {
  const { ask, post } = await withPasskey(t);
  const first = await ask();
  await ask();
  await ask();
  assert.equal((await post("/requests", TRANSFER)).body.code, "too_many_waiting");
  assert.equal((await post(`/requests/${first.id}/decline`)).status, 204);
  await ask();
});

test("password approvals: guessing is stopped, across requests and in parallel", async (t) => {
  const { send, signIn, money, start } = await setup(t, "guarded");
  const cookie = await signIn();
  const ask = async () => (await send("POST", "/requests", TRANSFER, cookie)).body.id as string;
  const [one, two] = [await ask(), await ask()];
  const guesses = await Promise.all(Array.from({ length: 12 }, (_, index) => send("POST", `/requests/${index % 2 ? one : two}/approve`, { password: `guess ${index}` }, cookie)));
  const codes = guesses.map((reply) => reply.body.code);
  assert.equal(codes.filter((code) => code === "wrong_password").length, 5);
  assert.equal(codes.filter((code) => code === "too_many_tries").length, 7);
  assert.equal((await send("POST", `/requests/${one}/approve`, { password }, cookie)).body.code, "too_many_tries");
  assert.deepEqual(money(), start);
});

// ---- The library by itself, where time and failures can be controlled -------

function library(action: Partial<ActionDefinition<unknown, unknown>> = {}) {
  let ran = 0;
  const approvals = createApprovals({
    store: sqliteStore(new DatabaseSync(":memory:")),
    lifetimeMs: 1_000,
    actions: {
      launch: {
        approvedBy: { method: "word", verify: (_session, { word }) => { if (word !== "go") throw new ApprovalError(403, "wrong_word", "No."); } },
        parse: (raw) => raw,
        describe: () => ({ what: "Launch" }),
        run: () => void ran++,
        ...action,
      },
    },
  });
  const session = { id: "s1", userId: 1 };
  const code = (work: Promise<unknown>) => work.then(() => "ok", (error: { code?: string; message: string }) => error.code ?? error.message);
  return { approvals, session, code, ran: () => ran };
}

test("an old request cannot be approved", async () => {
  const { approvals, session, code, ran } = library();
  const { id } = await approvals.request(session, "launch", {}, 0);
  assert.equal(await code(approvals.approve(session, id, { word: "go" }, 1_000)), "expired");
  const fresh = await approvals.request(session, "launch", {}, 0);
  assert.equal(await code(approvals.approve(session, fresh.id, { word: "go" }, 999)), "ok");
  assert.equal(ran(), 1);
});

test("an action that fails halfway is not run again with the same approval", async () => {
  let attempts = 0;
  const { approvals, session, code } = library({ run: () => { attempts++; throw new Error("power cut"); } });
  const { id } = await approvals.request(session, "launch", {});
  assert.equal(await code(approvals.approve(session, id, { word: "go" })), "power cut");
  assert.equal(await code(approvals.approve(session, id, { word: "go" })), "not_waiting");
  assert.equal(attempts, 1);
});

test("declining while a slow check is running wins", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  const { approvals, session, code, ran } = library({ approvedBy: { method: "slow", verify: () => waiting } });
  const { id } = await approvals.request(session, "launch", {});
  const approving = code(approvals.approve(session, id, {}));
  await new Promise((resolve) => setImmediate(resolve));
  await approvals.decline(session, id);
  release();
  assert.equal(await approving, "already_settled");
  assert.equal(ran(), 0);
});

test("only known actions exist, and a passkey action needs passkeys", async () => {
  const { approvals, session, code } = library();
  for (const kind of ["other", "constructor", "__proto__", undefined, {}]) assert.equal(await code(approvals.request(session, kind, {})), "unknown_action");
  assert.throws(() => library({ approvedBy: "passkey" }), /needs the passkeys option/);
});
