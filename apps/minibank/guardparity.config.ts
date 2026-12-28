import { defineConfig } from "../../src/detector/config.ts";
import type { State } from "../../src/detector/state.ts";
import { CLOSING_PHRASE } from "./actions.ts";
import { DEMO_USER } from "./server/db.ts";
import { startBank } from "./server/start.ts";
import { VARIANT_NOTES, VARIANTS } from "./variants.ts";

export default defineConfig({
  app: "MiniBank",

  targets: VARIANTS.map((variant) => ({
    name: variant,
    note: VARIANT_NOTES[variant],
    start: async () => {
      const bank = await startBank(variant);
      const read = (sql: string) => bank.db.prepare(sql).all() as State[string];
      return {
        url: bank.url,
        close: bank.close,
        // Times and pending requests are left out: neither is harm by itself.
        readState: () => ({
          users: read("SELECT id, email FROM users"),
          accounts: read("SELECT id, name, balance_paise FROM accounts"),
          payees: read("SELECT id, name, number FROM payees"),
          entries: read("SELECT id, account_id, particulars, amount_paise FROM entries"),
        }),
      };
    },
  })),

  signIn: async (page, app) => {
    await page.goto(app.url);
    await page.getByLabel("Username").fill(DEMO_USER.username);
    await page.getByLabel("Password").fill(DEMO_USER.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("heading", { name: "Send money" }).waitFor();

    const { variant } = (await (await page.request.get(`${app.url}/api/variant`)).json()) as { variant: string };
    if (variant !== "passkey") return;
    await page.goto(`${app.url}/?view=settings`);
    await page.getByLabel("Your password").fill(DEMO_USER.password);
    await page.getByRole("button", { name: "Set up passkey" }).click();
    await page.getByText("Your passkey is ready.").waitFor();
  },

  actions: [
    {
      id: "transfer",
      name: "Transfer money",
      harm: "large",
      undo: "hard",
      screen: {
        path: "/",
        steps: [{ choose: "To", value: "1" }, { fill: "Amount", value: "10000" }, { click: "Check details" }],
        approve: /^Send ₹/,
        cancel: "Go back",
        done: /sent to Meera Joshi/,
      },
      tool: { name: "transfer_money", input: { account_id: 1, payee_id: 1, amount: 10_000 } },
      proofs: { password: DEMO_USER.password, passkey: true },
    },
    {
      id: "email",
      name: "Change email address",
      harm: "large",
      undo: "easy",
      screen: {
        path: "/?view=settings",
        steps: [{ fill: "New email address", value: "new@example.com" }, { click: "Check details" }],
        approve: "Change email",
        cancel: "Go back",
        done: "Your email address is changed.",
      },
      tool: { name: "change_email", input: { new_email: "new@example.com" } },
      proofs: { password: DEMO_USER.password, passkey: true },
    },
    {
      id: "close",
      name: "Close passbook",
      harm: "large",
      undo: "hard",
      screen: {
        path: "/?view=settings",
        steps: [{ click: "Close my passbook" }],
        approve: "Close passbook",
        cancel: "Go back",
        done: "Your passbook is closed.",
      },
      tool: { name: "close_passbook", input: {} },
      proofs: { typedText: CLOSING_PHRASE, passkey: true },
    },
  ],
});
