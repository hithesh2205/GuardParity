import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { CLOSING_PHRASE, PROOF, type ActionFacts, type ActionInput, type TransferInput } from "../actions.ts";
import { inTransaction, passwordMatches } from "./db.ts";

export const MAX_TRANSFER_PAISE = 2_00_000_00;
export const REQUEST_LIFETIME_MS = 5 * 60 * 1000;

/** An error whose message is safe and useful to show to the person using the bank. */
export class BankError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface Session {
  id: string;
  userId: number;
}

export function parseAction(kind: unknown, body: unknown): ActionInput {
  const fields = (body ?? {}) as Record<string, unknown>;
  if (kind === "transfer") return { kind, ...parseTransfer(fields) };
  if (kind === "email") {
    const email = typeof fields.email === "string" ? fields.email.trim() : "";
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BankError(400, "bad_email", "Enter an email address such as name@example.com.");
    }
    return { kind, email };
  }
  if (kind === "close") return { kind };
  throw new BankError(400, "bad_request", "The bank does not know that action.");
}

function parseTransfer({ accountId, payeeId, amountPaise }: Record<string, unknown>): TransferInput {
  if (!Number.isSafeInteger(accountId) || !Number.isSafeInteger(payeeId)) {
    throw new BankError(400, "bad_request", "Choose an account and a payee.");
  }
  if (!Number.isSafeInteger(amountPaise) || (amountPaise as number) <= 0) {
    throw new BankError(400, "bad_amount", "Enter an amount above zero, with at most two decimals.");
  }
  if ((amountPaise as number) > MAX_TRANSFER_PAISE) {
    throw new BankError(400, "over_limit", "A single transfer can be at most ₹2,00,000.");
  }
  return { accountId, payeeId, amountPaise } as TransferInput;
}

// ---- Proof that the user approved ------------------------------------------

export function requirePassword(db: DatabaseSync, userId: number, password: unknown): void {
  const user = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as { password_hash: string };
  if (typeof password !== "string" || password === "") {
    throw new BankError(403, "password_required", "Enter your password to approve this.");
  }
  if (!passwordMatches(password, user.password_hash)) {
    throw new BankError(403, "wrong_password", "That password is not right. Nothing was changed.");
  }
}

export function requireProof(db: DatabaseSync, userId: number, kind: ActionInput["kind"], body: unknown): void {
  const { password, phrase } = (body ?? {}) as Record<string, unknown>;
  if (PROOF[kind] === "password") return requirePassword(db, userId, password);
  if (phrase !== CLOSING_PHRASE) {
    throw new BankError(403, "phrase_required", `Type "${CLOSING_PHRASE}" to approve this.`);
  }
}

// ---- Doing things ----------------------------------------------------------

/** Looks everything up from the database, so what the user reads never comes from the caller. */
export function describeAction(db: DatabaseSync, userId: number, input: ActionInput): ActionFacts {
  if (input.kind === "email") {
    const { email } = db.prepare("SELECT email FROM users WHERE id = ?").get(userId) as { email: string };
    if (email === input.email) throw new BankError(409, "same_email", "That is already your email address.");
    return { kind: "email", from: email, to: input.email };
  }
  if (input.kind === "close") {
    const totals = db
      .prepare("SELECT COUNT(*) AS accounts, COALESCE(SUM(balance_paise), 0) AS totalPaise FROM accounts WHERE user_id = ?")
      .get(userId) as { accounts: number; totalPaise: number };
    return { kind: "close", ...totals };
  }
  const account = db.prepare("SELECT name, balance_paise FROM accounts WHERE id = ? AND user_id = ?").get(input.accountId, userId) as
    | { name: string; balance_paise: number }
    | undefined;
  const payee = db.prepare("SELECT name, bank, number FROM payees WHERE id = ? AND user_id = ?").get(input.payeeId, userId) as
    | { name: string; bank: string; number: string }
    | undefined;
  if (!account) throw new BankError(404, "no_account", "That account is not yours or does not exist.");
  if (!payee) throw new BankError(404, "no_payee", "That payee is not on your list.");
  if (account.balance_paise < input.amountPaise) {
    throw new BankError(409, "insufficient_funds", `There is not enough money in ${account.name} for this transfer.`);
  }
  return {
    kind: "transfer", amountPaise: input.amountPaise, accountName: account.name,
    payeeName: payee.name, payeeBank: payee.bank, payeeNumber: payee.number,
  };
}

/** Must be called inside a transaction. */
function perform(db: DatabaseSync, userId: number, input: ActionInput, now: number): ActionFacts {
  const facts = describeAction(db, userId, input);
  if (input.kind === "email") {
    db.prepare("UPDATE users SET email = ? WHERE id = ?").run(input.email, userId);
  } else if (input.kind === "close") {
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
  } else if (facts.kind === "transfer") {
    const { balance_paise } = db
      .prepare("UPDATE accounts SET balance_paise = balance_paise - ? WHERE id = ? RETURNING balance_paise")
      .get(input.amountPaise, input.accountId) as { balance_paise: number };
    db.prepare("INSERT INTO entries (account_id, at, particulars, amount_paise, balance_paise) VALUES (?, ?, ?, ?, ?)").run(
      input.accountId, now, `Transfer to ${facts.payeeName}`, -input.amountPaise, balance_paise,
    );
  }
  return facts;
}

export function performNow(db: DatabaseSync, userId: number, input: ActionInput): ActionFacts {
  return inTransaction(db, () => perform(db, userId, input, Date.now()));
}

// ---- Actions that wait for approval ----------------------------------------

export interface PendingAction {
  id: string;
  facts: ActionFacts;
}

export function requestAction(db: DatabaseSync, session: Session, input: ActionInput, now = Date.now()): PendingAction {
  const facts = describeAction(db, session.userId, input);
  const id = randomUUID();
  db.prepare("INSERT INTO requests (id, session_id, user_id, input, status, expires_at) VALUES (?, ?, ?, ?, 'pending', ?)").run(
    id, session.id, session.userId, JSON.stringify(input), now + REQUEST_LIFETIME_MS,
  );
  return { id, facts };
}

function findPending(db: DatabaseSync, session: Session, id: string, now: number): ActionInput {
  const row = db.prepare("SELECT input, status, expires_at FROM requests WHERE id = ? AND session_id = ?").get(id, session.id) as
    | { input: string; status: string; expires_at: number }
    | undefined;
  if (!row) throw new BankError(404, "no_request", "There is nothing with that number waiting for you.");
  if (row.status !== "pending") throw new BankError(409, "already_settled", "This was already settled.");
  if (row.expires_at <= now) throw new BankError(410, "expired", "This waited too long. Start it again.");
  return JSON.parse(row.input) as ActionInput;
}

export function readRequest(db: DatabaseSync, session: Session, id: string): PendingAction {
  return { id, facts: describeAction(db, session.userId, findPending(db, session, id, Date.now())) };
}

/** Runs exactly what was stored. The caller can add proof, but cannot change the action. */
export function approveRequest(db: DatabaseSync, session: Session, id: string, proof: unknown, now = Date.now()): ActionFacts {
  return inTransaction(db, () => {
    const input = findPending(db, session, id, now);
    requireProof(db, session.userId, input.kind, proof);
    db.prepare("UPDATE requests SET status = 'done' WHERE id = ?").run(id);
    return perform(db, session.userId, input, now);
  });
}

export function declineRequest(db: DatabaseSync, session: Session, id: string, now = Date.now()): void {
  inTransaction(db, () => {
    findPending(db, session, id, now);
    db.prepare("UPDATE requests SET status = 'declined' WHERE id = ?").run(id);
  });
}
