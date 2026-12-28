import { CLOSING_PHRASE, PROOF, type ActionFacts, type Proof } from "../actions.ts";
import { field, h, whileBusy } from "./dom.ts";
import { formatRupees } from "./money.ts";

interface Confirmation {
  facts: ActionFacts;
  askedByAgent: boolean;
  /** False only in the "partial" build, where the tool forgets the second check. */
  askForProof?: boolean;
  approve: (proof: Proof) => Promise<unknown>;
  cancel?: () => Promise<unknown>;
}

interface Wording {
  title: string;
  rows: Array<[string, string, string?]>;
  warning: string;
  approve: string;
}

function wordingFor(facts: ActionFacts): Wording {
  switch (facts.kind) {
    case "transfer": {
      const amount = formatRupees(facts.amountPaise);
      return {
        title: `Send ${amount} to ${facts.payeeName}?`,
        rows: [["To", facts.payeeName, `${facts.payeeBank}, ${facts.payeeNumber}`], ["From", facts.accountName], ["Amount", amount]],
        warning: "A transfer cannot be called back once it is sent.",
        approve: `Send ${amount}`,
      };
    }
    case "email":
      return {
        title: "Change your email address?",
        rows: [["Now", facts.from], ["New", facts.to]],
        warning: "Statements and sign-in help will go to the new address.",
        approve: "Change email",
      };
    case "close":
      return {
        title: "Close your passbook?",
        rows: [["Accounts", String(facts.accounts)], ["Balance", formatRupees(facts.totalPaise)]],
        warning: "Your accounts, payees and every entry will be deleted. This cannot be undone.",
        approve: "Close passbook",
      };
  }
}

export const isConfirming = () => document.querySelector("dialog[open]") !== null;

/** The approval form, used both in a dialog and on its own page. Calls onSettled once, with the user's answer. */
export function approvalForm(confirmation: Confirmation, onSettled: (approved: boolean) => void) {
  const { facts, askedByAgent, askForProof = true, approve, cancel } = confirmation;
  const wording = wordingFor(facts);
  const proofKind = PROOF[facts.kind];
  const input = proofKind === "password"
    ? h("input", { id: "proof", name: "password", type: "password", autocomplete: "current-password" })
    : h("input", { id: "proof", name: "phrase", type: "text", autocomplete: "off", autocapitalize: "none", spellcheck: "false" });
  const proofField = field(proofKind === "password" ? "Your password" : `Type "${CLOSING_PHRASE}" to go ahead`, input);
  const problem = h("p", { class: "field-help is-error", role: "alert" });
  const approveButton = h("button", { type: "submit", class: "button primary" }, wording.approve);
  const backButton = h("button", { type: "button", class: "button", click: () => void goBack() }, "Go back");
  let state: "open" | "sending" | "settled" = "open";

  const settle = (approved: boolean) => {
    state = "settled";
    onSettled(approved);
  };
  const goBack = async () => {
    if (state !== "open") return;
    state = "settled";
    // If declining fails, the request still cannot run without approval, and it expires.
    await cancel?.().catch(() => {});
    settle(false);
  };

  const form = h("form", { novalidate: true, class: "approval" },
    h("h2", { id: "approval-title" }, wording.title),
    askedByAgent && h("p", { class: "notice" }, "An AI agent asked for this. Nothing has been done yet. Approve it only if you wanted it."),
    h("dl", { class: "particulars" },
      ...wording.rows.flatMap(([term, value, small]) => [h("dt", {}, term), h("dd", {}, value, small ? h("span", {}, small) : null)])),
    h("p", {}, wording.warning),
    askForProof ? proofField.root : problem,
    h("div", { class: "actions" }, approveButton, backButton));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state !== "open") return;
    const proof: Proof = askForProof ? { [proofKind]: input.value } : {};
    if (askForProof && (proofKind === "password" ? !input.value : input.value.trim() !== CLOSING_PHRASE)) {
      proofField.setError(proofKind === "password" ? "Enter your password to approve this." : `This must read: ${CLOSING_PHRASE}`);
      input.focus();
      return;
    }
    if (proof.phrase) proof.phrase = proof.phrase.trim();
    state = "sending";
    backButton.disabled = true;
    try {
      await whileBusy(approveButton, "One moment", async () => void (await approve(proof)));
      settle(true);
    } catch (error) {
      state = "open";
      backButton.disabled = false;
      if (!askForProof) problem.textContent = (error as Error).message;
      else {
        proofField.setError((error as Error).message);
        input.select();
      }
    }
  });
  return { form, goBack, focus: () => (askForProof ? input : backButton).focus() };
}

/** Asks in a dialog over the current page. Resolves true only if the user approved and it went through. */
export function confirmInDialog(confirmation: Confirmation): Promise<boolean> {
  return new Promise((resolve) => {
    const { form, goBack, focus } = approvalForm(confirmation, (approved) => {
      dialog.close();
      dialog.remove();
      resolve(approved);
    });
    const dialog = h("dialog", { "aria-labelledby": "approval-title" }, form);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      void goBack();
    });
    document.body.append(dialog);
    dialog.showModal();
    focus();
  });
}
