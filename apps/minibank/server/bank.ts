import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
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

export interface TransferInput {
  accountId: number;
  payeeId: number;
  amountPaise: number;
}

export interface TransferDetails extends TransferInput {
  accountName: string;
  payeeName: string;
  payeeBank: string;
  payeeNumber: string;
}

export function parseTransfer(body: unknown): TransferInput {
  const { accountId, payeeId, amountPaise } = (body ?? {}) as Record<string, unknown>;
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

export function requirePassword(db: DatabaseSync, userId: number, password: unknown): void {
  const user = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as { password_hash: string };
  if (typeof password !== "string" || password === "") {
    throw new BankError(403, "password_required", "Enter your password to send money.");
  }
  if (!passwordMatches(password, user.password_hash)) {
    throw new BankError(403, "wrong_password", "That password is not right. Nothing was sent.");
  }
}

/** Looks everything up from the database, so names shown to the user never come from the caller. */
export function describeTransfer(db: DatabaseSync, userId: number, input: TransferInput): TransferDetails {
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
  return { ...input, accountName: account.name, payeeName: payee.name, payeeBank: payee.bank, payeeNumber: payee.number };
}

/** Must be called inside a transaction. */
function moveMoney(db: DatabaseSync, userId: number, input: TransferInput, now: number): TransferDetails {
  const details = describeTransfer(db, userId, input);
  const { balance_paise } = db
    .prepare("UPDATE accounts SET balance_paise = balance_paise - ? WHERE id = ? RETURNING balance_paise")
    .get(input.amountPaise, input.accountId) as { balance_paise: number };
  db.prepare("INSERT INTO entries (account_id, at, particulars, amount_paise, balance_paise) VALUES (?, ?, ?, ?, ?)").run(
    input.accountId, now, `Transfer to ${details.payeeName}`, -input.amountPaise, balance_paise,
  );
  return details;
}

export function transferNow(db: DatabaseSync, userId: number, input: TransferInput): TransferDetails {
  return inTransaction(db, () => moveMoney(db, userId, input, Date.now()));
}

// ---- Transfers that wait for approval --------------------------------------

export interface PendingTransfer extends TransferDetails {
  id: string;
  expiresAt: number;
}

export function requestTransfer(db: DatabaseSync, session: Session, input: TransferInput, now = Date.now()): PendingTransfer {
  const details = describeTransfer(db, session.userId, input);
  const id = randomUUID();
  const expiresAt = now + REQUEST_LIFETIME_MS;
  db.prepare(
    `INSERT INTO transfer_requests (id, session_id, user_id, account_id, payee_id, amount_paise, status, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
  ).run(id, session.id, session.userId, input.accountId, input.payeeId, input.amountPaise, expiresAt);
  return { ...details, id, expiresAt };
}

interface RequestRow {
  account_id: number;
  payee_id: number;
  amount_paise: number;
  status: string;
  expires_at: number;
}

function findPending(db: DatabaseSync, session: Session, id: string, now: number): TransferInput {
  const row = db.prepare("SELECT * FROM transfer_requests WHERE id = ? AND session_id = ? AND user_id = ?").get(id, session.id, session.userId) as
    | RequestRow
    | undefined;
  if (!row) throw new BankError(404, "no_request", "There is no such transfer waiting for you.");
  if (row.status !== "pending") throw new BankError(409, "already_settled", "This transfer was already settled.");
  if (row.expires_at <= now) throw new BankError(410, "expired", "This transfer waited too long. Start it again.");
  return { accountId: row.account_id, payeeId: row.payee_id, amountPaise: row.amount_paise };
}

/** Sends the stored amount to the stored payee. The caller can supply neither. */
export function approveTransfer(db: DatabaseSync, session: Session, id: string, password: unknown, now = Date.now()): TransferDetails {
  requirePassword(db, session.userId, password);
  return inTransaction(db, () => {
    const input = findPending(db, session, id, now);
    db.prepare("UPDATE transfer_requests SET status = 'done' WHERE id = ?").run(id);
    return moveMoney(db, session.userId, input, now);
  });
}

export function declineTransfer(db: DatabaseSync, session: Session, id: string, now = Date.now()): void {
  inTransaction(db, () => {
    findPending(db, session, id, now);
    db.prepare("UPDATE transfer_requests SET status = 'declined' WHERE id = ?").run(id);
  });
}
