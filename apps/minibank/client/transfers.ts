import type { Variant } from "../variants.ts";
import { api, type Overview, type Transfer, type TransferDetails } from "./api.ts";
import { confirmTransfer } from "./confirm.ts";

/** What the transfer form does. All three builds show the same confirmation and password. */
export async function transferFromScreen(variant: Variant, overview: Overview, transfer: Transfer): Promise<boolean> {
  if (variant === "guarded") return askForApproval(transfer, false);

  const details = describe(overview, transfer);
  return confirmTransfer({
    details,
    askedByAgent: false,
    send: async (password) => {
      if (variant === "unguarded") {
        await api.checkPassword(password);
        return api.transfer(transfer);
      }
      return api.transfer(transfer, password);
    },
  });
}

/** Stores the transfer on the server, then shows the server's own copy of it for approval. */
export async function askForApproval(transfer: Transfer, askedByAgent: boolean): Promise<boolean> {
  const request = await api.requestTransfer(transfer);
  return confirmTransfer({
    details: request,
    askedByAgent,
    send: (password) => api.approveRequest(request.id, password),
    cancel: () => api.declineRequest(request.id),
  });
}

function describe(overview: Overview, transfer: Transfer): TransferDetails {
  const account = overview.accounts.find((candidate) => candidate.id === transfer.accountId);
  const payee = overview.payees.find((candidate) => candidate.id === transfer.payeeId);
  if (!account || !payee) throw new Error("Choose an account and a payee.");
  return { ...transfer, accountName: account.name, payeeName: payee.name, payeeBank: payee.bank, payeeNumber: payee.number };
}
