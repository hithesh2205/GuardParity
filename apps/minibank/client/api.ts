import type { ActionFacts, ActionInput, Proof } from "../actions.ts";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import type { Variant } from "../variants.ts";

export interface Account { id: number; name: string; number: string; balancePaise: number }
export interface Payee { id: number; name: string; bank: string; number: string }
export interface Overview { name: string; email: string; passkey: "ready" | "missing" | "not used"; accounts: Account[]; payees: Payee[] }
export interface Entry { id: number; at: number; particulars: string; amountPaise: number; balancePaise: number }
export interface PendingAction {
  id: string;
  facts: ActionFacts;
  method: "password" | "phrase" | "passkey";
  passkey?: PublicKeyCredentialRequestOptionsJSON;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, "offline", "The bank did not answer. Check that the server is running, then try again.");
  }
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, data?.code ?? "unknown", data?.message ?? "The bank sent back an error.");
  return data as T;
}

export const api = {
  variant: () => call<{ variant: Variant }>("GET", "/variant"),
  signIn: (username: string, password: string) => call("POST", "/session", { username, password }),
  signOut: () => call("DELETE", "/session"),
  overview: () => call<Overview>("GET", "/overview"),
  entries: (accountId: number) => call<Entry[]>("GET", `/accounts/${accountId}/entries`),
  checkPassword: (password: string) => call("POST", "/password-check", { password }),
  perform: ({ kind, ...input }: ActionInput, proof: Proof = {}) => call<ActionFacts>("POST", `/actions/${kind}`, { ...input, ...proof }),
  request: (input: ActionInput) => call<PendingAction>("POST", "/requests", input),
  readRequest: (id: string) => call<PendingAction>("GET", `/requests/${encodeURIComponent(id)}`),
  approve: (id: string, proof: Proof) => call<ActionFacts>("POST", `/requests/${encodeURIComponent(id)}/approve`, proof),
  startPasskey: (password: string) => call<PublicKeyCredentialCreationOptionsJSON>("POST", "/passkey/start", { password }),
  finishPasskey: (passkey: unknown) => call("POST", "/passkey/finish", passkey),
  decline: (id: string) => call("POST", `/requests/${encodeURIComponent(id)}/decline`),
};
