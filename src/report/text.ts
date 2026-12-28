import type { ActionReport } from "../detector/scan.ts";

/** Text from the scanned site must not add lines or terminal codes to the output. */
const oneLine = (text: string) => text.replace(/\p{Cc}+/gu, " ").trim();

/** One line per action, then the reasons for anything that needs attention. */
export function textReport(reports: ActionReport[]): string {
  const rows = reports.map((report) => [
    report.target,
    report.action,
    report.risk ? `${report.verdict.toUpperCase()} (${report.risk})` : report.verdict,
    oneLine(report.problem ?? "") || report.guards.map(({ guard, label }) => `${guard}: ${label}`).join("; "),
  ]);
  const heads = ["Version", "Action", "Result", "Checks"];
  const widths = heads.map((head, index) => Math.max(head.length, ...rows.map((row) => row[index]!.length)));
  const line = (cells: string[]) => cells.map((cell, index) => (index === cells.length - 1 ? cell : cell.padEnd(widths[index]!))).join("  ");
  return [line(heads), line(widths.slice(0, -1).map((width) => "-".repeat(width)).concat("------")), ...rows.map(line), "", summary(reports)].join("\n");
}

export const isUnprotected = (report: ActionReport) => report.verdict === "guard lost" || report.verdict === "screen check broken";

export function summary(reports: ActionReport[]): string {
  const count = (wanted: (report: ActionReport) => boolean) => reports.filter(wanted).length;
  const parts = [`${count(isUnprotected)} of ${reports.length} actions can happen without an approval the screen asks for.`];
  const hinted = count((report) => report.verdict === "depends on the agent");
  const unclear = count((report) => report.verdict === "inconclusive");
  if (hinted) parts.push(`${hinted} more ${hinted === 1 ? "depends" : "depend"} on the agent choosing to ask.`);
  if (unclear) parts.push(`${unclear} could not be judged.`);
  return parts.join(" ");
}
