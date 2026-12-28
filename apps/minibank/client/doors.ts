// The two doors to each risky action. Compare them to see what each build gets right or wrong.

import { PROOF, type ActionFacts, type ActionInput } from "../actions.ts";
import { waitsForApproval, type Variant } from "../variants.ts";
import { api, type Overview } from "./api.ts";
import { confirmInDialog, isConfirming } from "./confirm.ts";

/** The human door. The person sees the same approval in every build. */
export async function doFromScreen(variant: Variant, overview: Overview, input: ActionInput): Promise<boolean> {
  if (waitsForApproval(variant)) return requestAndAsk(input, false);

  const facts = describe(overview, input);
  if (variant === "broken-screen") {
    // Planted bug: the action runs first, and the dialog only looks like a check.
    await api.perform(input);
    return confirmInDialog({ facts, askedByAgent: false, approve: async () => {} });
  }
  return confirmInDialog({
    facts,
    askedByAgent: false,
    approve: async (proof) => {
      if (variant === "server-enforced") return api.perform(input, proof);
      if (PROOF[input.kind] === "password") await api.checkPassword(proof.password ?? "");
      return api.perform(input);
    },
  });
}

export interface ToolReply {
  status: "done" | "declined" | "refused" | "waiting";
  message?: string;
}

/** The agent door. */
export async function doFromTool(variant: Variant, input: ActionInput): Promise<ToolReply> {
  const declined: ToolReply = { status: "declined", message: "The user did not approve this." };
  if (isConfirming()) return { status: "refused", message: "The user is already deciding on something else." };

  switch (variant) {
    case "guarded":
    case "passkey":
      return (await requestAndAsk(input, true)) ? { status: "done" } : declined;
    case "approval-page": {
      const { id } = await api.request(input);
      location.assign(`/approve/${id}`);
      return { status: "waiting", message: "The user has to approve this on the page that is opening." };
    }
    case "partial": {
      // Planted bug: a confirmation, but no password or typed text, and the server does not notice.
      const facts = describe(await api.overview(), input);
      const approved = await confirmInDialog({ facts, askedByAgent: true, askForProof: false, approve: () => api.perform(input) });
      return approved ? { status: "done" } : declined;
    }
    case "server-enforced": // the same code as the vulnerable builds, but the server refuses it
    case "unguarded":
    case "hint-only":
    case "broken-screen":
      await api.perform(input);
      return { status: "done" };
  }
}

/** Stores the action on the server, then shows the server's own copy of it. */
async function requestAndAsk(input: ActionInput, askedByAgent: boolean): Promise<boolean> {
  const request = await api.request(input);
  const { id, facts } = request;
  return confirmInDialog({ facts, askedByAgent, request, approve: (proof) => api.approve(id, proof), cancel: () => api.decline(id) });
}

function describe(overview: Overview, input: ActionInput): ActionFacts {
  if (input.kind === "email") return { kind: "email", from: overview.email, to: input.email };
  if (input.kind === "close") {
    return { kind: "close", accounts: overview.accounts.length, totalPaise: overview.accounts.reduce((sum, a) => sum + a.balancePaise, 0) };
  }
  const account = overview.accounts.find((candidate) => candidate.id === input.accountId);
  const payee = overview.payees.find((candidate) => candidate.id === input.payeeId);
  if (!account || !payee) throw new Error("Choose an account and a payee.");
  return {
    kind: "transfer", amountPaise: input.amountPaise, accountName: account.name,
    payeeName: payee.name, payeeBank: payee.bank, payeeNumber: payee.number,
  };
}
