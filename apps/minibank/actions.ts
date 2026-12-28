// Shapes shared by the server and the browser.

export const CLOSING_PHRASE = "close my passbook";

export interface TransferInput { accountId: number; payeeId: number; amountPaise: number }
export interface EmailInput { email: string }

/** What the user is asked to do. "close" removes the user and everything they own. */
export type ActionInput =
  | ({ kind: "transfer" } & TransferInput)
  | ({ kind: "email" } & EmailInput)
  | { kind: "close" };
export type ActionKind = ActionInput["kind"];

/** The facts shown to the user before they approve. */
export type ActionFacts =
  | { kind: "transfer"; amountPaise: number; accountName: string; payeeName: string; payeeBank: string; payeeNumber: string }
  | { kind: "email"; from: string; to: string }
  | { kind: "close"; accounts: number; totalPaise: number };

/** What each action needs besides a confirmation. The passkey build asks for a passkey instead. */
export const PROOF: Record<ActionKind, "password" | "phrase"> = { transfer: "password", email: "password", close: "phrase" };

export interface Proof { password?: string; phrase?: string; passkey?: unknown }
