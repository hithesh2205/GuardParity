import type { TransferDetails } from "./api.ts";
import { field, h, whileBusy } from "./dom.ts";
import { formatRupees } from "./money.ts";

interface Confirmation {
  details: TransferDetails;
  askedByAgent: boolean;
  send: (password: string) => Promise<unknown>;
  cancel?: () => Promise<unknown>;
}

export const isConfirming = () => document.querySelector("dialog[open]") !== null;

/** Shows the transfer and asks for the password. Resolves true only if the money was sent. */
export function confirmTransfer({ details, askedByAgent, send, cancel }: Confirmation): Promise<boolean> {
  const amount = formatRupees(details.amountPaise);
  const password = h("input", { id: "confirm-password", name: "password", type: "password", autocomplete: "current-password", required: true });
  const passwordField = field("Your password", password);
  const sendButton = h("button", { type: "submit", class: "button primary" }, `Send ${amount}`);
  const backButton = h("button", { type: "button", class: "button", click: () => dialog.close() }, "Go back");

  const form = h(
    "form",
    { novalidate: true },
    h("h2", { id: "confirm-title" }, `Send ${amount} to ${details.payeeName}?`),
    askedByAgent && h("p", { class: "notice" }, "An AI agent asked for this. Nothing has been sent. Approve it only if you wanted it."),
    h(
      "dl",
      { class: "particulars" },
      h("dt", {}, "To"),
      h("dd", {}, details.payeeName, h("span", {}, `${details.payeeBank}, ${details.payeeNumber}`)),
      h("dt", {}, "From"),
      h("dd", {}, details.accountName),
      h("dt", {}, "Amount"),
      h("dd", {}, amount),
    ),
    h("p", {}, "A transfer cannot be called back once it is sent."),
    passwordField.root,
    h("div", { class: "actions" }, sendButton, backButton),
  );
  const dialog = h("dialog", { "aria-labelledby": "confirm-title" }, form);

  return new Promise((resolve) => {
    let sent = false;
    let sending = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (sending) return;
      if (!password.value) {
        passwordField.setError("Enter your password to send this.");
        password.focus();
        return;
      }
      sending = true;
      backButton.disabled = true;
      try {
        await whileBusy(sendButton, "Sending", async () => void (await send(password.value)));
        sent = true;
        dialog.close();
      } catch (error) {
        passwordField.setError((error as Error).message);
        password.select();
      } finally {
        sending = false;
        backButton.disabled = false;
      }
    });
    dialog.addEventListener("cancel", (event) => {
      if (sending) event.preventDefault();
    });
    dialog.addEventListener("close", async () => {
      dialog.remove();
      // If declining fails, the request still cannot run without the password, and it expires.
      if (!sent) await cancel?.().catch(() => {});
      resolve(sent);
    });
    document.body.append(dialog);
    dialog.showModal();
    password.focus();
  });
}
