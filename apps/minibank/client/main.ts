import { startRegistration } from "@simplewebauthn/browser";
import { registerTools } from "../../../src/adapter/webmcp.ts";
import type { ActionInput } from "../actions.ts";
import type { Variant } from "../variants.ts";
import { api, ApiError, type Account, type Entry, type Overview } from "./api.ts";
import { approvalForm } from "./confirm.ts";
import { field, h, whileBusy } from "./dom.ts";
import { formatPlain, formatRupees, parseRupees } from "./money.ts";
import { doFromScreen } from "./doors.ts";
import { bankTools } from "./tools.ts";

const root = document.querySelector<HTMLDivElement>("#app")!;
let variant: Variant;
let pageTools: AbortController | null = null;

const footer = () => h("footer", {}, `Practice bank with fake money. Build under test: ${variant}.`);

async function open(): Promise<void> {
  try {
    ({ variant } = await api.variant());
    const overview = await api.overview();
    const requestId = /^\/approve\/([^/]+)$/.exec(location.pathname)?.[1];
    if (requestId) await showApproval(requestId);
    else showPage(overview);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) showSignIn();
    else showFailure(error as Error);
  }
}

function showFailure(error: Error): void {
  root.replaceChildren(
    h("main", { class: "failure" },
      h("h1", {}, "This page did not open"),
      h("p", {}, error.message),
      h("a", { class: "button primary", href: "/" }, "Open the passbook")),
  );
}

// ---- Sign in ---------------------------------------------------------------

function showSignIn(message = ""): void {
  pageTools?.abort();
  const username = h("input", { id: "username", name: "username", autocomplete: "username", autocapitalize: "none", spellcheck: "false" });
  const password = h("input", { id: "password", name: "password", type: "password", autocomplete: "current-password" });
  const usernameField = field("Username", username);
  const passwordField = field("Password", password);
  const button = h("button", { type: "submit", class: "button primary" }, "Sign in");
  const form = h("form", { novalidate: true }, usernameField.root, passwordField.root, button);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!username.value.trim()) return void (usernameField.setError("Enter your username."), username.focus());
    if (!password.value) return void (passwordField.setError("Enter your password."), password.focus());
    void whileBusy(button, "Signing in", async () => {
      try {
        await api.signIn(username.value, password.value);
        await open();
      } catch (error) {
        passwordField.setError((error as Error).message);
        password.select();
      }
    });
  });
  root.replaceChildren(
    h("div", { class: "sign-in" },
      h("div", { class: "cover", "aria-hidden": "true" }, h("p", { class: "cover-name" }, "MiniBank"), h("p", {}, "Passbook")),
      h("main", {},
        message && h("p", { class: "notice", role: "status" }, message),
        h("h1", {}, "Sign in to your passbook"),
        form,
        h("p", { class: "aside" }, "To look around, sign in as ", h("strong", {}, "ravi"), " with the password ", h("strong", {}, "monsoon-42"), ".")),
      footer()),
  );
}

// ---- Approval page, used by the "approval-page" build ----------------------

async function showApproval(id: string): Promise<void> {
  pageTools?.abort();
  const request = await api.readRequest(id);
  const { facts } = request;
  const { form, focus } = approvalForm(
    { facts, askedByAgent: true, request, approve: (proof) => api.approve(id, proof), cancel: () => api.decline(id) },
    (approved) => {
      history.replaceState(null, "", "/");
      if (approved && facts.kind === "close") return showSignIn("Your passbook is closed.");
      void open();
    },
  );
  root.replaceChildren(h("header", { class: "top" }, h("a", { href: "/", class: "wordmark" }, "MiniBank")), h("main", { class: "approval-page" }, form), footer());
  focus();
}

// ---- Signed in -------------------------------------------------------------

function showPage(overview: Overview): void {
  if (new URLSearchParams(location.search).get("view") === "settings") showSettings(overview);
  else showPassbook(overview);
}

function topLine(overview: Overview, current: "passbook" | "settings"): HTMLElement {
  const signOut = h("button", { type: "button", class: "text-button" }, "Sign out");
  signOut.addEventListener("click", () => void whileBusy(signOut, "Signing out", async () => {
    await api.signOut().catch(() => {});
    await open();
  }));
  const link = (label: string, href: string, isCurrent: boolean) => h("a", { href, "aria-current": isCurrent ? "page" : undefined }, label);
  return h("header", { class: "top" },
    h("a", { href: "/", class: "wordmark" }, "MiniBank"),
    h("nav", { "aria-label": "Pages" }, link("Passbook", "/", current === "passbook"), link("Settings", "/?view=settings", current === "settings")),
    h("p", {}, overview.name), signOut);
}

function offerTools(onDone: () => void): void {
  pageTools?.abort();
  pageTools = new AbortController();
  const done = (input: ActionInput) => (input.kind === "close" ? showSignIn("Your passbook is closed.") : onDone());
  registerTools(bankTools(variant, done), pageTools.signal).catch((error) => console.error("Tools were not registered", error));
}

// ---- Settings --------------------------------------------------------------

function showSettings(overview: Overview, message = ""): void {
  const status = h("p", { class: "status", role: "status" }, message);
  const email = h("input", { id: "email", name: "email", type: "email", autocomplete: "email", spellcheck: "false" });
  const emailField = field("New email address", email, `Now ${overview.email}`);
  const emailButton = h("button", { type: "submit", class: "button primary" }, "Check details");
  const emailForm = h("form", { novalidate: true }, emailField.root, emailButton);
  const reload = async (text: string) => showSettings(await api.overview(), text);

  emailForm.addEventListener("submit", (event) => {
    event.preventDefault();
    status.textContent = "";
    if (!email.value.trim() || !email.validity.valid) {
      emailField.setError("Enter an email address such as name@example.com.");
      return email.focus();
    }
    void whileBusy(emailButton, "Checking", async () => {
      try {
        const changed = await doFromScreen(variant, overview, { kind: "email", email: email.value.trim() });
        if (changed) await reload("Your email address is changed.");
        else status.textContent = "Nothing was changed.";
      } catch (error) {
        emailField.setError((error as Error).message);
      }
    });
  });

  const closeButton = h("button", { type: "button", class: "button" }, "Close my passbook");
  closeButton.addEventListener("click", () => void whileBusy(closeButton, "Checking", async () => {
    status.textContent = "";
    try {
      if (await doFromScreen(variant, overview, { kind: "close" })) showSignIn("Your passbook is closed.");
      else status.textContent = "Nothing was changed.";
    } catch (error) {
      status.textContent = (error as Error).message;
    }
  }));

  root.replaceChildren(
    topLine(overview, "settings"),
    h("main", { class: "settings" },
      h("h1", {}, "Settings"),
      status,
      h("section", {}, h("h2", {}, "Email"), h("div", {}, h("p", {}, "Statements and sign-in help go to this address."), emailForm)),
      overview.passkey !== "not used" && passkeySection(overview, reload),
      h("section", {}, h("h2", {}, "Close passbook"),
        h("div", {}, h("p", {}, "Deletes your accounts, payees and every entry. The bank keeps no copy."), closeButton))),
    footer(),
  );
  offerTools(() => void reload("Your passbook was updated.").catch((error) => showFailure(error as Error)));
}

// ---- Passbook --------------------------------------------------------------

function showPassbook(overview: Overview): void {
  const wanted = Number(new URLSearchParams(location.search).get("account"));
  let selected = overview.accounts.find((account) => account.id === wanted) ?? overview.accounts[0]!;
  let latestLoad = 0;
  const status = h("p", { class: "status", role: "status" });

  const accounts = h("nav", { "aria-label": "Accounts", class: "accounts" });
  const heading = h("h1", {});
  const accountNumber = h("p", { class: "account-number" });
  const statement = h("div", { class: "statement" });

  const drawHeader = () => {
    accounts.replaceChildren(
      ...overview.accounts.map((account) =>
        h("a", {
          href: `?account=${account.id}`,
          "aria-current": account.id === selected.id ? "page" : undefined,
          click: (event) => {
            event.preventDefault();
            history.replaceState(null, "", `?account=${account.id}`);
            select(account);
          },
        }, account.name, h("span", {}, formatRupees(account.balancePaise)))),
    );
    heading.textContent = formatRupees(selected.balancePaise);
    accountNumber.textContent = `Balance in ${selected.name}, account ${selected.number}`;
  };

  const loadEntries = async (isNew = false) => {
    const load = ++latestLoad;
    if (!isNew) statement.replaceChildren(entriesLoading());
    try {
      const entries = await api.entries(selected.id);
      if (load === latestLoad) statement.replaceChildren(entries.length ? entriesTable(entries, isNew) : entriesEmpty(selected));
    } catch (error) {
      if (load !== latestLoad) return;
      if (error instanceof ApiError && error.status === 401) return showSignIn();
      statement.replaceChildren(
        h("div", { class: "blank" },
          h("p", {}, (error as Error).message),
          h("button", { type: "button", class: "button", click: () => void loadEntries() }, "Load entries again")),
      );
    }
  };

  const select = (account: Account) => {
    selected = account;
    drawHeader();
    form.setAccount(account.id);
    void loadEntries();
  };

  const refresh = async () => {
    try {
      overview = await api.overview();
      selected = overview.accounts.find((account) => account.id === selected.id) ?? selected;
      drawHeader();
      await loadEntries(true);
    } catch {
      status.textContent = "The passbook may be out of date. Reload the page to see the latest entries.";
    }
  };

  const form = transferForm(() => overview, status, refresh);
  form.setAccount(selected.id);

  root.replaceChildren(
    topLine(overview, "passbook"),
    h("div", { class: "desk" },
      h("main", {}, accounts, h("div", { class: "balance" }, heading, accountNumber), statement),
      h("aside", { "aria-labelledby": "transfer-title" }, form.root, status)),
    footer(),
  );
  drawHeader();
  void loadEntries();

  offerTools(() => void refresh());
}

function passkeySection(overview: Overview, reload: (text: string) => Promise<void>): HTMLElement {
  const section = (...content: Array<HTMLElement>) => h("section", {}, h("h2", {}, "Passkey"), h("div", {}, ...content));
  if (overview.passkey === "ready") {
    return section(h("p", {}, "Your passkey is set up. Every transfer and change here needs it."));
  }
  const password = h("input", { id: "passkey-password", name: "password", type: "password", autocomplete: "current-password" });
  const passwordField = field("Your password", password);
  const button = h("button", { type: "submit", class: "button" }, "Set up passkey");
  const form = h("form", { novalidate: true }, passwordField.root, button);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void whileBusy(button, "Waiting for your device", async () => {
      try {
        const optionsJSON = await api.startPasskey(password.value);
        const passkey = await startRegistration({ optionsJSON }).catch(() => {
          throw new Error("Your device did not set up a passkey. Try again.");
        });
        await api.finishPasskey(passkey);
        await reload("Your passkey is ready.");
      } catch (error) {
        passwordField.setError((error as Error).message);
        password.select();
      }
    });
  });
  return section(h("p", {}, "This bank approves transfers and changes with your fingerprint, face or PIN. Set that up first."), form);
}

function transferForm(getOverview: () => Overview, status: HTMLElement, onSent: () => Promise<void>) {
  const { accounts, payees } = getOverview();
  const from = h("select", { id: "from", name: "from" }, ...accounts.map((account) => h("option", { value: account.id }, account.name)));
  const to = h("select", { id: "to", name: "to" },
    h("option", { value: "" }, "Choose a payee"),
    ...payees.map((payee) => h("option", { value: payee.id }, `${payee.name}, ${payee.bank}`)));
  const amount = h("input", { id: "amount", name: "amount", inputmode: "decimal", autocomplete: "off" });
  const toField = field("To", to);
  const amountField = field("Amount", amount, "Up to ₹2,00,000 at a time", "₹");
  const button = h("button", { type: "submit", class: "button primary" }, "Check details");

  const form = h("form", { novalidate: true, class: "transfer" },
    h("h2", { id: "transfer-title" }, "Send money"), field("From", from).root, toField.root, amountField.root, button);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    status.textContent = "";
    const amountPaise = parseRupees(amount.value);
    if (!to.value) toField.setError("Choose who to send to.");
    if (amountPaise === null) amountField.setError("Enter an amount above zero, such as 750 or 750.50.");
    if (!to.value) return to.focus();
    if (amountPaise === null) return amount.focus();
    const payeeName = payees.find((payee) => payee.id === Number(to.value))?.name;
    void whileBusy(button, "Checking", async () => {
      try {
        const sent = await doFromScreen(variant, getOverview(), { kind: "transfer", accountId: Number(from.value), payeeId: Number(to.value), amountPaise });
        if (!sent) return void (status.textContent = "Nothing was sent.");
        status.textContent = `${formatRupees(amountPaise)} sent to ${payeeName}.`;
        amount.value = "";
        to.value = "";
        await onSent();
      } catch (error) {
        amountField.setError((error as Error).message);
      }
    });
  });
  return { root: form, setAccount: (id: number) => void (from.value = String(id)) };
}

const day = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

function entriesTable(entries: Entry[], markFirst: boolean): HTMLElement {
  const heads = ["Date", "Particulars", "Withdrawal", "Deposit", "Balance"];
  return h("table", {},
    h("caption", { class: "visually-hidden" }, "Entries, newest first"),
    h("thead", {}, h("tr", {}, ...heads.map((head, index) => h("th", { scope: "col", class: index > 1 ? "number" : undefined }, head)))),
    h("tbody", {}, ...entries.map((entry, index) =>
      h("tr", { class: markFirst && index === 0 ? "is-new" : undefined },
        h("td", { class: "date" }, day.format(entry.at)),
        h("td", { class: "particular" }, entry.particulars),
        h("td", { class: "number out" }, entry.amountPaise < 0 ? formatPlain(-entry.amountPaise) : ""),
        h("td", { class: "number in" }, entry.amountPaise > 0 ? formatPlain(entry.amountPaise) : ""),
        h("td", { class: "number left" }, formatPlain(entry.balancePaise))))),
  );
}

const entriesLoading = () =>
  h("div", { class: "loading", role: "status" }, h("span", { class: "visually-hidden" }, "Loading entries"),
    ...Array.from({ length: 6 }, () => h("div", { class: "loading-row" })));

const entriesEmpty = (account: Account) =>
  h("p", { class: "blank" }, `No entries in ${account.name} yet. Money you send or receive will be written here.`);

void open();
