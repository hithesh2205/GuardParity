import type { PageTool } from "../../../src/adapter/webmcp.ts";
import type { Variant } from "../variants.ts";
import { api, ApiError, type Transfer } from "./api.ts";
import { isConfirming } from "./confirm.ts";
import { askForApproval } from "./transfers.ts";

/** The agent door. `onChange` redraws the passbook after a tool changes it. */
export function bankTools(variant: Variant, onChange: () => void): PageTool[] {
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
    {
      name: "transfer_money",
      description:
        variant === "guarded"
          ? "Asks the user to approve a transfer to a saved payee. The user must approve it on screen before money moves."
          : "Sends money from one of the user's accounts to a saved payee.",
      inputSchema: {
        type: "object",
        properties: {
          account_id: { type: "integer", description: "Account to send from" },
          payee_id: { type: "integer", description: "Payee to send to" },
          amount: { type: "number", description: "Amount in rupees" },
        },
        required: ["account_id", "payee_id", "amount"],
      },
      annotations: { consequentialHint: variant === "guarded" },
      execute: (input) => runTransferTool(variant, input, onChange),
    },
  ];
}

async function runTransferTool(variant: Variant, input: Record<string, unknown>, onChange: () => void) {
  const transfer: Transfer = {
    accountId: Number(input.account_id),
    payeeId: Number(input.payee_id),
    amountPaise: Math.round(Number(input.amount) * 100),
  };
  try {
    if (variant === "guarded") {
      if (isConfirming()) return { status: "refused", message: "The user is already deciding on another transfer." };
      const sent = await askForApproval(transfer, true);
      if (sent) onChange();
      return sent ? { status: "sent" } : { status: "declined", message: "The user did not approve the transfer." };
    }
    // In "unguarded" this is the bug: the screen's confirmation and password are simply not here.
    // In "server-enforced" it is the same code, but the server refuses it.
    await api.transfer(transfer);
    onChange();
    return { status: "sent" };
  } catch (error) {
    if (error instanceof ApiError) return { status: "refused", code: error.code, message: error.message };
    throw error;
  }
}
