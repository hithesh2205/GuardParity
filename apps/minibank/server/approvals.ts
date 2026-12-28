import type { DatabaseSync } from "node:sqlite";
import { createApprovals, createPasskeys, sqliteStore, type ActionDefinition, type Session } from "../../../src/approval/index.ts";
import { PROOF, type ActionFacts, type ActionInput, type ActionKind } from "../actions.ts";
import type { Variant } from "../variants.ts";
import type { AppOptions } from "./app.ts";
import { describeAction, parseAction, performNow, requireProof } from "./bank.ts";

/** Puts MiniBank's three risky actions behind the approval library. */
export function protect(db: DatabaseSync, variant: Variant, { origin, onEvent }: AppOptions) {
  const store = sqliteStore(db);
  const events = onEvent ? { onEvent } : {};
  const passkeys = createPasskeys({ siteName: "MiniBank", origin, store, ...events });

  const action = (kind: ActionKind): ActionDefinition<ActionInput, ActionFacts> => ({
    approvedBy:
      variant === "passkey"
        ? "passkey"
        : { method: PROOF[kind], verify: (session, proof) => requireProof(db, Number(session.userId), kind, proof) },
    parse: (raw) => parseAction(kind, raw),
    describe: (session, input) => describeAction(db, Number(session.userId), input),
    run: (session: Session, input) => {
      performNow(db, Number(session.userId), input);
      if (kind === "close") store.forget(session.userId);
    },
  });

  const approvals = createApprovals({
    store, passkeys, ...events,
    actions: { transfer: action("transfer"), email: action("email"), close: action("close") },
  });
  return { approvals, passkeys };
}
