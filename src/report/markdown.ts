import type { ActionReport } from "../detector/scan.ts";
import type { ReportInfo } from "./html.ts";
import { isUnprotected, summary } from "./text.ts";

/** Text from the scanned site, made safe inside a Markdown table. */
export const cell = (value: unknown) =>
  String(value).replace(/\p{Cc}+/gu, " ").replace(/[\\`*_{}[\]()<>#|!~&@:]/g, (character) => `&#${character.charCodeAt(0)};`);

export function markdownReport(info: ReportInfo, reports: ActionReport[]): string {
  const rows = reports.map((report) => {
    const result = report.risk ? `**${report.risk}: ${report.verdict}**` : report.verdict;
    const checks = report.problem
      ? cell(report.problem)
      : report.guards.map(({ guard, label }) => `${guard}: ${label === "Lost" || label === "Broken on screen" ? `**${label}**` : label}`).join("<br>");
    return `| ${cell(report.target)} | ${cell(report.action)} | ${result} | ${checks} |`;
  });
  const reasons = reports.filter(isUnprotected).flatMap((report) =>
    report.guards
      .filter(({ label }) => label === "Lost" || label === "Broken on screen")
      .map(({ guard, reason }) => `- **${cell(report.action)}** (${cell(report.target)}), ${guard}: ${cell(reason)}`));
  return [
    `## GuardParity: ${cell(info.app)}`, "", summary(reports), "",
    "| Version | Action | Result | Checks |", "|---|---|---|---|", ...rows, "",
    ...(reasons.length ? ["### What to fix", "", ...reasons, ""] : []),
  ].join("\n");
}
