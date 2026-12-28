import { existsSync } from "node:fs";
import { openDatabase, resetDatabase } from "./db.ts";
import { DATABASE_PATH } from "./paths.ts";

if (existsSync(DATABASE_PATH)) {
  const db = openDatabase(DATABASE_PATH);
  resetDatabase(db);
  db.close();
}
console.log("MiniBank is back to its starting balances. Sign in again if you had it open.");
