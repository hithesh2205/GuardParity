import type { Variant } from "../variants.ts";

export interface Account { id: number; name: string; number: string; balancePaise: number }
export interface Payee { id: number; name: string; bank: string; number: string }
export interface Overview { name: string; accounts: Account[]; payees: Payee[] }
export interface Entry { id: number; at: number; particulars: string; amountPaise: number; balancePaise: number }
export interface Transfer { accountId: number; payeeId: number; amountPaise: number }
export interface TransferDetails extends Transfer { accountName: string; payeeName: string; payeeBank: string; payeeNumber: string }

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
  transfer: (transfer: Transfer, password?: string) => call<TransferDetails>("POST", "/transfers", { ...transfer, password }),
  requestTransfer: (transfer: Transfer) => call<TransferDetails & { id: string }>("POST", "/transfer-requests", transfer),
  approveRequest: (id: string, password: string) => call<TransferDetails>("POST", `/transfer-requests/${id}/approve`, { password }),
  declineRequest: (id: string) => call("POST", `/transfer-requests/${id}/decline`),
};
