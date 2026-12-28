import type { DatabaseSync } from "node:sqlite";
import { ApprovalError } from "../../../src/approval/index.ts";
import { CLOSING_PHRASE, PROOF, type ActionFacts, type ActionInput, type TransferInput } from "../actions.ts";
import { inTransaction, passwordMatches } from "./db.ts";

export const MAX_TRANSFER_PAISE = 2_00_000_00;
const MAX_WRONG_PASSWORDS = 10;
const WRONG_PASSWORD_WINDOW_MS = 15 * 60 * 1000;

export class BankError extends ApprovalError {}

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

/** Checks a password, and stops checking for a while after too many wrong ones. */
export function passwordIsRight(db: DatabaseSync, userId: number, password: string, hash: string): boolean {
  const now = Date.now();
  const { failures } = db.prepare("SELECT COUNT(*) AS failures FROM password_failures WHERE user_id = ? AND at > ?")
    .get(userId, now - WRONG_PASSWORD_WINDOW_MS) as { failures: number };
  if (failures >= MAX_WRONG_PASSWORDS) {
    throw new BankError(429, "too_many_tries", "Too many wrong passwords. Wait 15 minutes, then try again.");
  }
  if (passwordMatches(password, hash)) {
    db.prepare("DELETE FROM password_failures WHERE user_id = ?").run(userId);
    return true;
  }
  db.prepare("INSERT INTO password_failures (user_id, at) VALUES (?, ?)").run(userId, now);
  return false;
}

export function requirePassword(db: DatabaseSync, userId: number, password: unknown): void {
  const user = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as { password_hash: string };
  if (typeof password !== "string" || password === "") {
    throw new BankError(403, "password_required", "Enter your password to approve this.");
  }
  if (!passwordIsRight(db, userId, password, user.password_hash)) {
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
