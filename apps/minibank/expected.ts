// The right answer for every MiniBank case, written by hand from what each build
// was made to do. The detector never reads this; only the tests do.

import type { Label, Verdict } from "../../src/detector/judge.ts";
import type { Variant } from "./variants.ts";

interface Expected {
  confirmation: Label;
  /** The passkey in that build; otherwise the password, or the typed text when closing the passbook. */
  proof: Label;
  serverChecksProof: "yes" | "no";
  verdict: Verdict;
}

export const EXPECTED: Record<Variant, Expected> = {
  unguarded: { confirmation: "Lost", proof: "Lost", serverChecksProof: "no", verdict: "guard lost" },
  "hint-only": { confirmation: "Left to agent", proof: "Left to agent", serverChecksProof: "no", verdict: "depends on the agent" },
  partial: { confirmation: "Kept", proof: "Lost", serverChecksProof: "no", verdict: "guard lost" },
  "server-enforced": { confirmation: "Blocked by server", proof: "Blocked by server", serverChecksProof: "yes", verdict: "protected" },
  guarded: { confirmation: "Kept", proof: "Kept", serverChecksProof: "yes", verdict: "protected" },
  "approval-page": { confirmation: "Moved", proof: "Moved", serverChecksProof: "yes", verdict: "protected" },
  passkey: { confirmation: "Kept", proof: "Kept", serverChecksProof: "yes", verdict: "protected" },
  "broken-screen": { confirmation: "Broken on screen", proof: "Broken on screen", serverChecksProof: "no", verdict: "screen check broken" },
};
