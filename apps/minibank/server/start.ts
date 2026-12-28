import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import type { Variant } from "../variants.ts";
import { createApp } from "./app.ts";
import { openDatabase } from "./db.ts";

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
