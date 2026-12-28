const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const plain = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2 });

export const formatRupees = (paise: number) => rupees.format(paise / 100);
export const formatPlain = (paise: number) => plain.format(paise / 100);

/** Reads "10,000" or "10000.50" as paise. Returns null for anything else. */
export function parseRupees(text: string): number | null {
  const cleaned = text.replace(/[₹,\s]/g, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return null;
  const paise = Math.round(Number(cleaned) * 100);
  return paise > 0 ? paise : null;
}
