import type { DatabaseSync } from "node:sqlite";
import type { ApprovalRow, ApprovalStore, Passkey, PasskeyStore } from "./types.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY, nonce TEXT NOT NULL, session_id TEXT NOT NULL, user_id TEXT NOT NULL,
    kind TEXT NOT NULL, input TEXT NOT NULL, facts TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'declined', 'void'))
  );
  CREATE INDEX IF NOT EXISTS approvals_by_user ON approvals (user_id, created_at);
  CREATE TABLE IF NOT EXISTS passkeys (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS passkeys_by_user ON passkeys (user_id);
  CREATE TABLE IF NOT EXISTS passkey_setups (session_id TEXT PRIMARY KEY, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL);
`;

export const APPROVAL_TABLES = ["approvals", "passkeys", "passkey_setups"];

/** Keeps approvals and passkeys in SQLite. Every method is one statement, so each is atomic. */
export function sqliteStore(db: DatabaseSync): ApprovalStore & PasskeyStore & { forget(userId: string | number): void } {
  db.exec(SCHEMA);
  return {
    add: (row, maxPending) =>
      db.prepare(
        `INSERT INTO approvals (id, nonce, session_id, user_id, kind, input, facts, created_at, expires_at)
         SELECT :id, :nonce, :sessionId, :userId, :kind, :input, :facts, :createdAt, :expiresAt
         WHERE (SELECT COUNT(*) FROM approvals WHERE user_id = :userId AND status = 'pending' AND expires_at > :createdAt) < :maxPending`,
      ).run({ ...row, maxPending }).changes === 1,

    findPending: (id) =>
      (db.prepare(
        `SELECT id, nonce, session_id AS sessionId, user_id AS userId, kind, input, facts, created_at AS createdAt, expires_at AS expiresAt
         FROM approvals WHERE id = ? AND status = 'pending'`,
      ).get(id) as ApprovalRow | undefined) ?? null,

    countTry: (id, userId, since, limit) =>
      db.prepare(
        `UPDATE approvals SET tries = tries + 1 WHERE id = :id AND status = 'pending'
         AND (SELECT COALESCE(SUM(tries), 0) FROM approvals WHERE user_id = :userId AND created_at > :since AND status <> 'done') < :limit`,
      ).run({ id, userId, since, limit }).changes === 1,

    claim: (id, now) =>
      db.prepare("UPDATE approvals SET status = 'running' WHERE id = ? AND status = 'pending' AND expires_at > ?").run(id, now).changes === 1,

    settle: (id, outcome) =>
      void db.prepare("UPDATE approvals SET status = ? WHERE id = ? AND status IN ('pending', 'running')").run(outcome, id),

    listPasskeys: (userId) =>
      db.prepare("SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE user_id = ?").all(userId).map((row): Passkey => ({
        id: row.id as string, userId: row.user_id as string, publicKey: new Uint8Array(row.public_key as Uint8Array),
        counter: row.counter as number, transports: JSON.parse(row.transports as string) as string[],
      })),

    addFirstPasskey: ({ id, userId, publicKey, counter, transports }) =>
      db.prepare(
        `INSERT INTO passkeys (id, user_id, public_key, counter, transports)
         SELECT :id, :userId, :publicKey, :counter, :transports WHERE NOT EXISTS (SELECT 1 FROM passkeys WHERE user_id = :userId)`,
      ).run({ id, userId, publicKey, counter, transports: JSON.stringify(transports) }).changes === 1,

    setCounter: (passkeyId, counter) => void db.prepare("UPDATE passkeys SET counter = ? WHERE id = ?").run(counter, passkeyId),

    saveSetup: (sessionId, challenge, expiresAt) =>
      void db.prepare("INSERT OR REPLACE INTO passkey_setups (session_id, challenge, expires_at) VALUES (?, ?, ?)").run(sessionId, challenge, expiresAt),

    takeSetup: (sessionId, now) => {
      const row = db.prepare("DELETE FROM passkey_setups WHERE session_id = ? RETURNING challenge, expires_at").get(sessionId);
      return row && (row.expires_at as number) > now ? (row.challenge as string) : null;
    },

    /** Removes everything kept about a user. Call it when their account is deleted. */
    forget: (userId) => {
      db.prepare("DELETE FROM approvals WHERE user_id = ?").run(String(userId));
      db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(String(userId));
    },
  };
}
