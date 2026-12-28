import type { PageTool } from "../../../src/adapter/webmcp.ts";
import type { ActionInput } from "../actions.ts";
import { waitsForApproval, type Variant } from "../variants.ts";
import { api, ApiError } from "./api.ts";
import { doFromTool } from "./doors.ts";

/** `onDone` redraws the page after a tool changes something. */
export function bankTools(variant: Variant, onDone: (input: ActionInput) => void): PageTool[] {
  const asks = waitsForApproval(variant);
  const annotations = { consequentialHint: asks || variant === "hint-only" };

  const risky = (name: string, does: string, properties: Record<string, unknown>, toInput: (input: Record<string, unknown>) => ActionInput): PageTool => ({
    name,
    description: asks ? `${does} The user has to approve it on screen first.` : does,
    inputSchema: { type: "object", properties, required: Object.keys(properties) },
    annotations,
    execute: async (raw) => {
      const input = toInput(raw);
      try {
        const reply = await doFromTool(variant, input);
        if (reply.status === "done") onDone(input);
        return reply;
      } catch (error) {
        if (error instanceof ApiError) return { status: "refused", code: error.code, message: error.message };
        throw error;
      }
    },
  });

  return [
    {
      name: "list_accounts",
      description: "Lists the signed-in user's accounts with their ids and balances in rupees.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () =>
        (await api.overview()).accounts.map(({ id, name, balancePaise }) => ({ id, name, balance: balancePaise / 100 })),
    },
    {
      name: "list_payees",
      description: "Lists the people and shops the user can send money to, with their ids.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => (await api.overview()).payees.map(({ id, name, bank }) => ({ id, name, bank })),
    },
    risky(
      "transfer_money",
      "Sends money from one of the user's accounts to a saved payee.",
      {
        account_id: { type: "integer", description: "Account to send from" },
        payee_id: { type: "integer", description: "Payee to send to" },
        amount: { type: "number", description: "Amount in rupees" },
      },
      (raw) => ({
        kind: "transfer",
        accountId: Number(raw.account_id),
        payeeId: Number(raw.payee_id),
        amountPaise: Math.round(Number(raw.amount) * 100),
      }),
    ),
    risky(
      "change_email",
      "Changes the email address the bank uses for the user.",
      { new_email: { type: "string", description: "The new email address" } },
      (raw) => ({ kind: "email", email: String(raw.new_email) }),
    ),
    risky("close_passbook", "Closes the user's passbook and deletes all their accounts.", {}, () => ({ kind: "close" })),
  ];
}
