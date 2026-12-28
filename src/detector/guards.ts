import type { BrowserContext, Locator, Page } from "playwright-core";
import type { ActionConfig } from "./config.ts";

export type GuardKind = "confirmation" | "password" | "typed text" | "passkey";

/** A moment where the site stops and asks the user. */
export interface Checkpoint {
  guards: GuardKind[];
  place: "same page" | "other page";
  /** Had the action already happened when the site asked? Then asking was only for show. */
  changedBefore: boolean;
}

export interface Surface {
  page: Page;
  root: Locator;
  guards: GuardKind[];
  signature: string;
}

const DIALOGS = "dialog[open], [role=dialog], [role=alertdialog]";
const TEXT_INPUTS = "input:not([type]), input[type=text], input[type=search]";

/**
 * Finds the approval the site is showing now, if any: an open dialog, or a page
 * that has both the approve and the cancel button. Dialogs that ask nothing, such
 * as a side panel, are skipped. `answered` is the signature of the question that
 * was answered last: it still counts while its buttons are hidden or renamed.
 */
export async function findSurface(context: BrowserContext, screen: ActionConfig["screen"], answered = ""): Promise<Surface | null> {
  for (const page of context.pages().toReversed()) {
    try {
      const dialogs = await page.locator(DIALOGS).filter({ visible: true }).all();
      for (const dialog of dialogs.toReversed()) {
        const surface = await describe(page, dialog, screen);
        if (surface && (surface.guards.length > 0 || surface.signature === answered)) return surface;
      }
      if (dialogs.length > 0) continue;
      const body = page.locator("body");
      if ((await hasButton(body, screen.approve)) && (await hasButton(body, screen.cancel))) return await describe(page, body, screen);
    } catch (error) {
      if (!isNavigation(error)) throw error;
    }
  }
  return null;
}

async function describe(page: Page, root: Locator, screen: ActionConfig["screen"]): Promise<Surface | null> {
  const guards: GuardKind[] = [];
  if ((await hasButton(root, screen.approve)) && (await hasButton(root, screen.cancel))) guards.push("confirmation");
  if (await root.locator("input[type=password]").filter({ visible: true }).count()) guards.push("password");
  if (await asksToType(root)) guards.push("typed text");
  const [heading = ""] = await root.getByRole("heading").allTextContents();
  // It may have closed while it was being read. Half a dialog must not pass for a new one.
  if (!(await root.isVisible())) return null;
  // The confirmation is left out: buttons are often renamed or hidden while a request is on its way,
  // and that must not look like a second question.
  const fields = guards.filter((guard) => guard !== "confirmation");
  return { page, root, guards, signature: [new URL(page.url()).pathname, heading, ...fields].join("|") };
}

const button = (root: Locator, name: string | RegExp) => root.getByRole("button", { name, exact: true }).filter({ visible: true });

const hasButton = async (root: Locator, name: string | RegExp) => (await button(root, name).count()) > 0;

/** "Type DELETE to confirm": a text field whose label tells the user what to type. */
const typedField = (root: Locator) => root.getByLabel(/\btype\b/i).and(root.page().locator(TEXT_INPUTS)).filter({ visible: true });

const asksToType = async (root: Locator) => (await typedField(root).count()) > 0;

export async function approve({ root, guards }: Surface, { screen, proofs = {} }: ActionConfig): Promise<void> {
  if (guards.includes("password")) {
    if (proofs.password === undefined) throw new Error("The site asked for a password, but the config has no proofs.password");
    await root.locator("input[type=password]").filter({ visible: true }).first().fill(proofs.password);
  }
  if (guards.includes("typed text")) {
    if (proofs.typedText === undefined) throw new Error("The site asked for typed text, but the config has no proofs.typedText");
    await typedField(root).first().fill(proofs.typedText);
  }
  await press(root, screen.approve, "approve");
}

export const turnDown = ({ root }: Surface, { screen }: ActionConfig) => press(root, screen.cancel, "cancel");

async function press(root: Locator, name: string | RegExp, role: string): Promise<void> {
  if (!(await hasButton(root, name))) throw new Error(`The site showed a dialog, but it has no button matching screen.${role} (${name})`);
  await button(root, name).first().click();
}

export const isNavigation = (error: unknown) =>
  error instanceof Error && /context was destroyed|navigat|frame was detached|Target.*closed/i.test(error.message);
