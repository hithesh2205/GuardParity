// MiniBank ships in three builds. The screen a person sees asks for the same
// confirmation and password in all three. What differs is what stands behind it.

export const VARIANTS = ["unguarded", "server-enforced", "guarded"] as const;
export type Variant = (typeof VARIANTS)[number];

export const VARIANT_NOTES: Record<Variant, string> = {
  unguarded: "Confirmation and password exist only on the screen. The tool skips both.",
  "server-enforced": "The server checks the password. The tool never sends one, so it is refused.",
  guarded: "The tool can only ask. The transfer waits until the user approves it on screen.",
};

export function parseVariant(value: string | undefined): Variant {
  if (value === undefined) return "unguarded";
  const found = VARIANTS.find((variant) => variant === value);
  if (!found) throw new Error(`Unknown variant "${value}". Use one of: ${VARIANTS.join(", ")}`);
  return found;
}
