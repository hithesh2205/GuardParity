import { DatabaseSync } from "node:sqlite";
import { APPROVAL_TABLES } from "../../../src/approval/index.ts";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const DEMO_USER = { username: "ravi", password: "monsoon-42", name: "Ravi Kulkarni", email: "ravi@example.com" };

/** Raise this when the tables change. An older demo database is then rebuilt. */
const SCHEMA_VERSION = 3;
const TABLES = [...APPROVAL_TABLES, "requests", "transfer_requests", "password_failures", "entries", "payees", "accounts", "sessions", "users"];

const SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    email TEXT NOT NULL, password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, number TEXT NOT NULL, balance_paise INTEGER NOT NULL CHECK (balance_paise >= 0)
  );
  CREATE TABLE IF NOT EXISTS payees (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, bank TEXT NOT NULL, number TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, particulars TEXT NOT NULL,
    amount_paise INTEGER NOT NULL, balance_paise INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS password_failures (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL
  );
`;

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (user_version !== SCHEMA_VERSION) {
    for (const table of TABLES) db.exec(`DROP TABLE IF EXISTS ${table}`);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
  db.exec(SCHEMA);
  const { count } = db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number };
  if (count === 0) seed(db);
  return db;
}

/** Runs work in one transaction: either all of it is saved, or none of it. */
export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function resetDatabase(db: DatabaseSync): void {
  const existing = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
  for (const table of APPROVAL_TABLES) if (existing.has(table)) db.exec(`DELETE FROM ${table}`);
  db.exec("DELETE FROM users"); // everything else belongs to a user and goes with it
  seed(db);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(password, salt, 32).toString("hex")}`;
}

export function passwordMatches(password: string, stored: string): boolean {
  const [salt = "", hash = ""] = stored.split(":");
  return timingSafeEqual(scryptSync(password, Buffer.from(salt, "hex"), 32), Buffer.from(hash, "hex"));
}

/** Hashing is slow on purpose. Every scan run seeds a new bank, so the demo user's hash is made once. */
let demoHash: string | undefined;

export function addUser(db: DatabaseSync, user: { username: string; password: string; name: string; email: string }): number {
  const result = db
    .prepare("INSERT INTO users (username, name, email, password_hash) VALUES (?, ?, ?, ?)")
    .run(user.username, user.name, user.email, user === DEMO_USER ? (demoHash ??= hashPassword(user.password)) : hashPassword(user.password));
  return Number(result.lastInsertRowid);
}

export function addAccount(db: DatabaseSync, userId: number, name: string, number: string, history: Array<[string, string, number]>): number {
  const id = Number(
    db.prepare("INSERT INTO accounts (user_id, name, number, balance_paise) VALUES (?, ?, ?, 0)").run(userId, name, number)
      .lastInsertRowid,
  );
  const addEntry = db.prepare(
    "INSERT INTO entries (account_id, at, particulars, amount_paise, balance_paise) VALUES (?, ?, ?, ?, ?)",
  );
  let balance = 0;
  for (const [date, particulars, rupees] of history) {
    const amount = Math.round(rupees * 100);
    balance += amount;
    addEntry.run(id, Date.parse(`${date}+05:30`), particulars, amount, balance);
  }
  db.prepare("UPDATE accounts SET balance_paise = ? WHERE id = ?").run(balance, id);
  return id;
}

export function addPayee(db: DatabaseSync, userId: number, name: string, bank: string, number: string): number {
  return Number(
    db.prepare("INSERT INTO payees (user_id, name, bank, number) VALUES (?, ?, ?, ?)").run(userId, name, bank, number)
      .lastInsertRowid,
  );
}

function seed(db: DatabaseSync): void {
  inTransaction(db, () => {
    const user = addUser(db, DEMO_USER);
    addAccount(db, user, "Savings", "5021 0044 7718", [
      ["2026-10-31T09:00", "Balance brought forward", 38450.5],
      ["2026-11-01T10:12", "Salary, Deccan Print Works", 52300],
      ["2026-11-03T18:40", "Rent, November", -16500],
      ["2026-11-07T08:55", "Electricity, MSEDCL", -1842],
      ["2026-11-15T19:21", "Groceries, Pai Stores", -2316.75],
      ["2026-11-22T13:05", "Cash withdrawal, Karve Road", -5000],
      ["2026-12-01T10:09", "Salary, Deccan Print Works", 52300],
      ["2026-12-03T18:32", "Rent, December", -16500],
      ["2026-12-09T09:14", "Electricity, MSEDCL", -1690],
      ["2026-12-18T20:02", "Train tickets, Pune to Hubballi", -1284],
    ]);
    addAccount(db, user, "Household", "5021 0044 9032", [
      ["2026-11-30T09:00", "Balance brought forward", 7200],
      ["2026-12-05T11:30", "School fees, second term", -4100],
      ["2026-12-12T17:45", "Plumber, kitchen tap", -650],
    ]);
    addPayee(db, user, "Meera Joshi", "Canara Bank", "1108 2230 5164");
    addPayee(db, user, "Pai Stores", "Saraswat Bank", "0420 7781 3009");
    addPayee(db, user, "Anil Deshpande", "Bank of Baroda", "2991 6400 8127");
  });
}
