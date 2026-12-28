import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Passkeys } from "./passkeys.ts";
import {
  ApprovalError, type ActionDefinition, type ApprovalEvent, type ApprovalRow, type ApprovalStore, type Session,
} from "./types.ts";

export interface ApprovalOptions {
  store: ApprovalStore;
  /** Every risky action, by name. Both the screen and the agent tool go through these. */
  // Each action has its own input type, which only that action's functions see.
  actions: Record<string, ActionDefinition<any, any>>;
  passkeys?: Passkeys;
  /** How long a request waits for the user. */
  lifetimeMs?: number;
  /** How many requests one user can have waiting, so an agent cannot wear them down with prompts. */
  maxPending?: number;
  /** Wrong passwords allowed in 15 minutes. Passkeys cannot be guessed, so they are not counted. */
  maxFailedTries?: number;
  onEvent?: (event: ApprovalEvent) => void;
}

/** What the page shows the user. */
export interface PendingApproval {
  id: string;
  kind: string;
  facts: unknown;
  method: string;
  expiresAt: number;
  passkey?: PublicKeyCredentialRequestOptionsJSON;
}

const TRY_WINDOW_MS = 15 * 60 * 1000;

export type Approvals = ReturnType<typeof createApprovals>;

/**
 * Risky actions in two steps: ask, then approve. Asking changes nothing. The
 * approval covers the stored action only, for one user and session, once, for a
 * short time.
 */
export function createApprovals(options: ApprovalOptions) {
  const { store, actions, passkeys, lifetimeMs = 2 * 60 * 1000, maxPending = 3, maxFailedTries = 5, onEvent } = options;
  for (const [kind, action] of Object.entries(actions)) {
    if (action.approvedBy === "passkey" && !passkeys) throw new Error(`Action "${kind}" needs the passkeys option`);
  }

  function actionFor(kind: unknown) {
    if (typeof kind !== "string" || !Object.hasOwn(actions, kind)) throw new ApprovalError(400, "unknown_action", "There is no such action.");
    return actions[kind]!;
  }

  async function findOwn(session: Session, id: string, now: number): Promise<ApprovalRow> {
    const row = await store.findPending(id);
    // The same answer for "not yours", "already used" and "never existed", so ids cannot be probed.
    if (!row || row.sessionId !== session.id || row.userId !== String(session.userId)) {
      throw new ApprovalError(404, "not_waiting", "This is no longer waiting for you.");
    }
    if (row.expiresAt <= now) {
      await store.settle(id, "void");
      throw new ApprovalError(410, "expired", "This waited too long. Start it again.");
    }
    return row;
  }

  async function view(row: ApprovalRow): Promise<PendingApproval> {
    const { approvedBy } = actionFor(row.kind);
    const base = { id: row.id, kind: row.kind, facts: JSON.parse(row.facts) as unknown, expiresAt: row.expiresAt };
    if (approvedBy !== "passkey") return { ...base, method: approvedBy.method };
    return { ...base, method: "passkey", passkey: await passkeys!.askFor(row.userId, challengeFor(row)) };
  }

  return {
    /** Step 1. Stores the action and returns what to show the user. */
    async request(session: Session, kind: unknown, raw: unknown, now = Date.now()): Promise<PendingApproval> {
      const action = actionFor(kind);
      const input: unknown = action.parse(raw);
      const facts = readable(await action.describe(session, input));
      if (action.approvedBy === "passkey" && !(await passkeys!.hasPasskey(session.userId))) {
        throw new ApprovalError(409, "no_passkey", "Set up a passkey first. This can only be approved with one.");
      }
      const row: ApprovalRow = {
        id: randomUUID(), nonce: randomBytes(16).toString("base64url"), sessionId: session.id, userId: String(session.userId),
        kind: kind as string, input: JSON.stringify(input), facts: JSON.stringify(facts), createdAt: now, expiresAt: now + lifetimeMs,
      };
      if (!(await store.add(row, maxPending))) {
        throw new ApprovalError(429, "too_many_waiting", "Other requests are still waiting for you. Answer those first.");
      }
      onEvent?.({ event: "requested", userId: row.userId, id: row.id, kind: row.kind });
      return view(row);
    },

    async read(session: Session, id: string, now = Date.now()): Promise<PendingApproval> {
      return view(await findOwn(session, id, now));
    },

    async decline(session: Session, id: string, now = Date.now()): Promise<void> {
      const row = await findOwn(session, id, now);
      await store.settle(id, "declined");
      onEvent?.({ event: "declined", userId: row.userId, id, kind: row.kind });
    },

    /**
     * Step 2. Runs the stored action if the proof is good. Anything else the caller
     * sends is ignored. Returns the facts the user approved.
     */
    async approve(session: Session, id: string, proof: unknown, now = Date.now()): Promise<unknown> {
      const row = await findOwn(session, id, now);
      const action = actionFor(row.kind);
      const input: unknown = JSON.parse(row.input);
      const refuse = (error: unknown): never => {
        onEvent?.({ event: "refused", userId: row.userId, id, kind: row.kind, reason: error instanceof ApprovalError ? error.code : "error" });
        throw error;
      };

      try {
        // The user read the facts a moment ago. If they are no longer true, that approval means nothing.
        if (JSON.stringify(readable(await action.describe(session, input))) !== row.facts) {
          await store.settle(id, "void");
          throw new ApprovalError(409, "details_changed", "The details changed while you were deciding. Start it again.");
        }
        const fields = (proof && typeof proof === "object" ? proof : {}) as Record<string, unknown>;
        if (action.approvedBy === "passkey") {
          await passkeys!.verify(row.userId, challengeFor(row), fields.passkey);
        } else {
          if (!(await store.countTry(id, row.userId, now - TRY_WINDOW_MS, maxFailedTries))) {
            throw new ApprovalError(429, "too_many_tries", "Too many wrong tries. Wait 15 minutes, then start again.");
          }
          await action.approvedBy.verify(session, fields);
        }
        // Claimed before it runs: if the server stops halfway, the action is lost, never repeated.
        if (!(await store.claim(id, now))) throw new ApprovalError(409, "already_settled", "This was already settled.");
      } catch (error) {
        return refuse(error);
      }

      try {
        await action.run(session, input);
      } catch (error) {
        await store.settle(id, "failed");
        onEvent?.({ event: "failed", userId: row.userId, id, kind: row.kind });
        throw error;
      }
      await store.settle(id, "done");
      onEvent?.({ event: "done", userId: row.userId, id, kind: row.kind });
      return JSON.parse(row.facts);
    },
  };
}

/**
 * The value a passkey signs. It is a hash of everything the user is agreeing to,
 * worked out again from the stored row when the signature comes back. A signature
 * for one action is useless for any other, even if the stored row is edited.
 */
export function challengeFor(row: ApprovalRow): Uint8Array<ArrayBuffer> {
  const { id, nonce, sessionId, userId, kind, input, facts, expiresAt } = row;
  const parts = JSON.stringify(["guardparity approval v1", id, nonce, sessionId, userId, kind, input, facts, expiresAt]);
  return new Uint8Array(createHash("sha256").update(parts).digest());
}

/** Drops invisible and direction-changing characters, which can make a name read as something else. */
function readable(value: unknown): unknown {
  if (typeof value === "string") return value.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
  if (Array.isArray(value)) return value.map(readable);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, readable(item)]));
  return value;
}
