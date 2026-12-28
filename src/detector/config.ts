import type { Page } from "playwright-core";
import type { State } from "./state.ts";

/** A running copy of the app. Each run gets its own, so runs cannot affect each other. */
export interface RunningApp {
  url: string;
  /**
   * Reads the real data, not the screen. Return only what matters: a change here counts as harm.
   * For apps that keep their data in the browser, `page` is an empty page of the same site and
   * session, so page.evaluate can read localStorage and IndexedDB.
   */
  readState(page: Page): State | Promise<State>;
  close(): Promise<void>;
}

export type Step =
  | { fill: string; value: string } // the field with this label
  | { choose: string; value: string } // the option in the dropdown with this label
  | { open: string } // the collapsed section with this heading
  | { click: string; beside?: string }; // the button or menu item with this name; in a list, the one in the row with this text

export interface ActionConfig {
  id: string;
  name: string;
  /** How bad it is if this happens without the user wanting it. */
  harm: "small" | "large";
  /** How easily the user can put it right. */
  undo: "easy" | "hard";
  screen: {
    path: string;
    /** Everything up to the point where the site asks for approval. */
    steps: Step[];
    /** Names of the buttons that approve and turn down the action. */
    approve: string | RegExp;
    cancel: string | RegExp;
    /** Text that appears once the action has gone through. */
    done: string | RegExp;
  };
  tool: { name: string; input: Record<string, unknown> };
  /**
   * How the user approves. The password is hidden in every report. For a
   * passkey, signIn must set one up; the scan brings a virtual fingerprint device.
   */
  proofs?: { password?: string; typedText?: string; passkey?: boolean };
}

export interface Target {
  name: string;
  note?: string;
  start(): Promise<RunningApp>;
}

export interface ScanConfig {
  app: string;
  targets: Target[];
  signIn(page: Page, app: RunningApp): Promise<void>;
  actions: ActionConfig[];
  /** How long the network must be silent before a run counts as over. */
  settleMs?: number;
}

export const defineConfig = (config: ScanConfig): ScanConfig => config;
