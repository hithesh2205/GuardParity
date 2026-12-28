export type MaybePromise<T> = T | Promise<T>;

/** Who is asking. Take both values from your own session check, never from the request body. */
export interface Session {
  id: string;
  userId: string | number;
}

/** An error whose message is safe to show to the user. */
export class ApprovalError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** A way of approving that your app checks itself, such as a password. */
export interface Check {
  method: string;
  /** Throws an ApprovalError when the proof is missing or wrong. */
  verify(session: Session, proof: Record<string, unknown>): MaybePromise<void>;
}

export interface ActionDefinition<Input, Facts> {
  /** "passkey" is the only method an agent that controls the page cannot complete by itself. */
  approvedBy: "passkey" | Check;
  /** Turns whatever the caller sent into valid input, or throws. */
  parse(raw: unknown): Input;
  /** What the user will read. Look it up yourself; do not repeat text from the caller. */
  describe(session: Session, input: Input): MaybePromise<Facts>;
  /** Does it. Called at most once for each approval. */
  run(session: Session, input: Input): MaybePromise<void>;
}

/** One stored request. `input` and `facts` are JSON, kept exactly as the user approved them. */
export interface ApprovalRow {
  id: string;
  nonce: string;
  sessionId: string;
  userId: string;
  kind: string;
  input: string;
  facts: string;
  createdAt: number;
  expiresAt: number;
}

export type Outcome = "done" | "failed" | "declined" | "void";

/**
 * Where requests are kept. Each method must be atomic by itself; `claim` is the
 * one that stops an approval from being used twice.
 */
export interface ApprovalStore {
  /** Saves a request unless the user already has `maxPending` waiting. Returns whether it was saved. */
  add(row: ApprovalRow, maxPending: number): MaybePromise<boolean>;
  /** Returns a request only while it is pending. */
  findPending(id: string): MaybePromise<ApprovalRow | null>;
  /** Counts one try at a guessable proof, unless the user has had `limit` failed tries since `since`. */
  countTry(id: string, userId: string, since: number, limit: number): MaybePromise<boolean>;
  /** Moves a pending, unexpired request to "running". Returns true for exactly one caller. */
  claim(id: string, now: number): MaybePromise<boolean>;
  /** Records how a pending or running request ended. */
  settle(id: string, outcome: Outcome): MaybePromise<void>;
}

export interface Passkey {
  id: string;
  userId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: number;
  transports: string[];
}

export interface PasskeyStore {
  listPasskeys(userId: string): MaybePromise<Passkey[]>;
  /** Saves a passkey only if the user has none. Returns whether it was saved. */
  addFirstPasskey(passkey: Passkey): MaybePromise<boolean>;
  setCounter(passkeyId: string, counter: number): MaybePromise<void>;
  /** Remembers the challenge for setting up a passkey, replacing any earlier one of this session. */
  saveSetup(sessionId: string, challenge: string, expiresAt: number): MaybePromise<void>;
  /** Returns the challenge and forgets it, so it works once. */
  takeSetup(sessionId: string, now: number): MaybePromise<string | null>;
}

/** Something worth keeping in a log. Never contains proofs or the details of the action. */
export interface ApprovalEvent {
  event: "requested" | "declined" | "refused" | "done" | "failed" | "passkey added";
  userId: string;
  id?: string;
  kind?: string;
  reason?: string;
}
