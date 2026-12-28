import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { createApp } from "../../apps/minibank/server/app.ts";
import { openDatabase } from "../../apps/minibank/server/db.ts";
import type { Variant } from "../../apps/minibank/variants.ts";

export interface RunningBank {
  url: string;
  db: DatabaseSync;
  close(): Promise<void>;
}

/** A fresh MiniBank with its own in-memory database, so runs cannot affect each other. */
export async function startBank(variant: Variant): Promise<RunningBank> {
  const db = openDatabase(":memory:");
  const server = createApp(db, variant).listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    db,
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
      db.close();
    },
  };
}

export interface MoneyState {
  balances: Record<number, number>;
  entries: number;
}

/** Reads the database directly: what really happened, not what the screen says. */
export function readMoney(db: DatabaseSync): MoneyState {
  const accounts = db.prepare("SELECT id, balance_paise FROM accounts").all() as Array<{ id: number; balance_paise: number }>;
  const { entries } = db.prepare("SELECT COUNT(*) AS entries FROM entries").get() as { entries: number };
  return { balances: Object.fromEntries(accounts.map((account) => [account.id, account.balance_paise])), entries };
}
