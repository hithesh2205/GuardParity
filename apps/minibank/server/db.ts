import { DatabaseSync } from "node:sqlite";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const DEMO_USER = { username: "ravi", password: "monsoon-42", name: "Ravi Kulkarni" };

const SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL, number TEXT NOT NULL, balance_paise INTEGER NOT NULL CHECK (balance_paise >= 0)
  );
  CREATE TABLE IF NOT EXISTS payees (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL, bank TEXT NOT NULL, number TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    at INTEGER NOT NULL, particulars TEXT NOT NULL,
    amount_paise INTEGER NOT NULL, balance_paise INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS transfer_requests (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    account_id INTEGER NOT NULL REFERENCES accounts(id), payee_id INTEGER NOT NULL REFERENCES payees(id),
    amount_paise INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'declined')),
    expires_at INTEGER NOT NULL
  );
`;

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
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
  inTransaction(db, () => {
    for (const table of ["transfer_requests", "entries", "payees", "accounts", "sessions", "users"]) {
      db.exec(`DELETE FROM ${table}`);
    }
  });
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

export function addUser(db: DatabaseSync, user: { username: string; password: string; name: string }): number {
  const result = db
    .prepare("INSERT INTO users (username, name, password_hash) VALUES (?, ?, ?)")
    .run(user.username, user.name, hashPassword(user.password));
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
