import { mkdirSync } from "node:fs";
import { parseVariant, VARIANT_NOTES } from "../variants.ts";
import { createApp } from "./app.ts";
import { DEMO_USER, openDatabase } from "./db.ts";
import { DATABASE_PATH } from "./paths.ts";
import path from "node:path";

const variant = parseVariant(process.argv[2]);
const port = Number(process.env.PORT ?? 4180);

mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
// Local only: MiniBank is vulnerable on purpose and must not be reachable from the network.
const origin = `http://localhost:${port}`;
const app = createApp(openDatabase(DATABASE_PATH), variant, {
  origin: () => origin,
  onEvent: (event) => console.log(JSON.stringify({ at: new Date().toISOString(), ...event })),
});
app.listen(port, "127.0.0.1", (error) => {
  if (error) throw error;
  console.log(`MiniBank (${variant}) is at ${origin}`);
  console.log(VARIANT_NOTES[variant]);
  console.log(`Sign in as ${DEMO_USER.username} with ${DEMO_USER.password}`);
});
