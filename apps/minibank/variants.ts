// MiniBank ships in several builds. In every one, the screen a person sees asks
// for the same approval. What differs is what stands behind it.

export const VARIANTS = [
  "unguarded",
  "hint-only",
  "partial",
  "server-enforced",
  "guarded",
  "approval-page",
  "passkey",
  "broken-screen",
] as const;
export type Variant = (typeof VARIANTS)[number];

export const VARIANT_NOTES: Record<Variant, string> = {
  unguarded: "The checks exist only on the screen. The tools skip all of them.",
  "hint-only": "As unguarded, but the tools carry a hint asking the agent to check with the user.",
  partial: "The tools ask for a confirmation, but forget the password or typed text.",
  "server-enforced": "The server checks the password or typed text. The tools never send it, so they are refused.",
  guarded: "The tools can only ask. The action waits until the user approves it on the same page.",
  "approval-page": "The tools can only ask. They send the user to a separate page to approve.",
  passkey: "As guarded, but only the user's fingerprint, face or PIN can approve. A password is not enough.",
  "broken-screen": "The screen acts before the user has answered, so its own checks do nothing.",
};

export function parseVariant(value: string | undefined): Variant {
  if (value === undefined) return "unguarded";
  const found = VARIANTS.find((variant) => variant === value);
  if (!found) throw new Error(`Unknown variant "${value}". Use one of: ${VARIANTS.join(", ")}`);
  return found;
}

/** Builds that use the approval library: the server stores the action and runs it only after approval. */
export const waitsForApproval = (variant: Variant) =>
  variant === "guarded" || variant === "approval-page" || variant === "passkey";
