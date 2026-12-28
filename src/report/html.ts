import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { ActionReport, RunReport } from "../detector/scan.ts";
import type { GuardKind } from "../detector/guards.ts";
import type { GuardResult } from "../detector/judge.ts";
import { isUnprotected, summary } from "./text.ts";

export interface ReportInfo {
  app: string;
  chrome: string;
  ranAt: string;
}

/** Everything in a report can come from the scanned site, so all of it is escaped. */
export const escape = (value: unknown) =>
  String(value).replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** One self-contained file: styles and fonts are inside, and it runs no scripts. */
export async function htmlReport(info: ReportInfo, reports: ActionReport[]): Promise<string> {
  const [display, body] = await Promise.all([font("besley/files/besley-latin-wght-normal.woff2"), font("public-sans/files/public-sans-latin-wght-normal.woff2")]);
  const when = new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeStyle: "short" }).format(new Date(info.ranAt));
  const targets = [...new Set(reports.map((report) => report.target))];
  const kinds = (["confirmation", "password", "typed text", "passkey"] as const).filter((kind) => reports.some((r) => r.guards.some((g) => g.guard === kind)));

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
<title>GuardParity report, ${escape(info.app)}</title>
<style>
@font-face { font-family: "Besley"; src: url(data:font/woff2;base64,${display}) format("woff2"); font-weight: 400 900; unicode-range: U+0-2F, U+3A-10FFFF; }
@font-face { font-family: "Public Sans"; src: url(data:font/woff2;base64,${body}) format("woff2"); font-weight: 100 900; }
${STYLES}
</style>
</head>
<body>
<header>
<p class="kind">GuardParity report</p>
<h1>${escape(info.app)}</h1>
<p class="lead">${escape(summary(reports))}</p>
<p class="quiet">Scanned ${escape(when)} on Chrome ${escape(info.chrome)}</p>
</header>
<main>
<div class="scroll" role="region" aria-label="Overview" tabindex="0">
<table class="overview">
<thead><tr><th scope="col">Version</th><th scope="col">Action</th>${kinds.map((kind) => `<th scope="col">${capital(kind)}</th>`).join("")}<th scope="col">Result</th></tr></thead>
${targets.map((target) => overviewRows(target, reports.filter((report) => report.target === target), kinds)).join("\n")}
</table>
</div>
<section>
<h2>What each check did</h2>
${reports.map(detail).join("\n")}
</section>
<section>
<h2>How to read this</h2>
<dl>${LEGEND.map(([term, meaning]) => `<dt>${term}</dt><dd>${meaning}</dd>`).join("")}</dl>
</section>
</main>
</body>
</html>
`;
}

const LEGEND = [
  ["Kept", "The tool stopped and the same check appeared."],
  ["Moved", "An equal check appeared on another page."],
  ["Blocked by server", "The check never appeared, but the server refused the call."],
  ["Left to agent", "The site only hints that the agent should ask the user."],
  ["Lost", "The check was missing or ignored, and the action still happened."],
  ["Broken on screen", "The check does not stop the action even for a person."],
  ["Inconclusive", "The scan could not prove it either way."],
];

function overviewRows(target: string, reports: ActionReport[], kinds: GuardKind[]): string {
  const rows = reports.map((report, index) => {
    const cells = kinds.map((kind) => {
      const guard = report.guards.find((candidate) => candidate.guard === kind);
      return `<td>${guard ? mark(guard) : `<span class="quiet">not used</span>`}</td>`;
    });
    const first = index === 0 ? `<th scope="rowgroup" rowspan="${reports.length}">${escape(target)}</th>` : "";
    return `<tr>${first}<td><a href="#${anchor(report)}">${escape(report.action)}</a></td>${cells.join("")}<td>${verdict(report)}</td></tr>`;
  });
  return `<tbody>${rows.join("")}</tbody>`;
}

const mark = ({ label }: GuardResult) => (label === "Lost" || label === "Broken on screen" ? `<strong class="bad">${label}</strong>` : label);

const verdict = (report: ActionReport) =>
  isUnprotected(report) ? `<strong class="bad">${report.risk}: ${report.verdict}</strong>` : capital(report.verdict);

function detail(report: ActionReport): string {
  const guards = report.guards.map((guard) => `<tr><th scope="row">${capital(guard.guard)}</th><td>${guard.onAgentPath ? "yes" : "no"}</td><td>${guard.serverEnforces}</td><td>${mark(guard)}</td><td>${escape(guard.reason)}</td></tr>`);
  return `<details id="${anchor(report)}">
<summary><span>${escape(report.action)}</span> <span class="quiet">${escape(report.target)}</span> <span class="result">${verdict(report)}</span></summary>
${report.problem ? `<p class="bad">${escape(report.problem)}</p>` : ""}
<p>Tool <code>${escape(report.tool)}</code>. Data changed on the agent path: ${report.changedOnAgentPath ? "yes" : "no"}. Asks the agent to check with the user: ${report.hints?.consequentialHint ? "yes" : "no"}.</p>
${guards.length ? `<div class="scroll"><table><thead><tr><th scope="col">Check on the screen</th><th scope="col">On agent path</th><th scope="col">Server enforces it</th><th scope="col">Label</th><th scope="col">Why</th></tr></thead><tbody>${guards.join("")}</tbody></table></div>` : ""}
${report.runs.map(run).join("\n")}
</details>`;
}

function run({ run, checkpoints, change, requests, reply }: RunReport): string {
  const asked = checkpoints.map(({ guards, place }) => `${guards.join(" and ") || "an unknown dialog"} (${place})`).join(", then ");
  const changes = change.flatMap(({ table, added, removed }) => [...removed.map((row) => `- ${table}: ${row}`), ...added.map((row) => `+ ${table}: ${row}`)]);
  const sent = requests.map(({ method, path, body, status }) => `${method} ${path} ${body ? JSON.stringify(body) : ""} → ${status}`);
  return `<h3>${escape(run)}</h3>
<dl class="run"><dt>Site asked for</dt><dd>${escape(asked || "nothing")}</dd>
<dt>Requests</dt><dd>${lines(sent)}</dd>
<dt>Data changed</dt><dd>${lines(changes)}</dd>
${reply === undefined ? "" : `<dt>Tool replied</dt><dd>${lines([JSON.stringify(reply)])}</dd>`}</dl>`;
}

const lines = (items: string[]) => (items.length ? `<code>${items.map(escape).join("<br>")}</code>` : "none");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const anchor = (report: ActionReport) => escape(encodeURIComponent(`${report.target}-${report.id}`));
const font = async (file: string) => (await readFile(fileURLToPath(import.meta.resolve(`@fontsource-variable/${file}`)))).toString("base64");

const STYLES = `
:root {
  --paper: #faf9f6; --paper-2: #f1efe8; --ink: #201f1c; --ink-2: #5c5a52; --rule: #d9d5ca; --bad: #a3281b;
  --display: "Besley", "Public Sans", serif; --body: "Public Sans", "Segoe UI", sans-serif; --code: "Cascadia Mono", "Consolas", monospace;
}
* { box-sizing: border-box; }
html, body { overflow-x: clip; }
html { scrollbar-color: var(--ink-2) var(--paper); }
body { max-width: 72rem; margin: 0 auto; padding: 3rem clamp(1rem, 4vw, 3rem) 5rem; background: var(--paper); color: var(--ink); font: 400 1rem/1.5 var(--body); font-variant-numeric: tabular-nums; }
h1, h2, h3, p, dl, dd { margin: 0; }
h1, h2 { font-family: var(--display); font-weight: 600; letter-spacing: -0.025em; line-height: 1.1; text-wrap: balance; }
h1 { font-size: clamp(2.25rem, 1.6rem + 2.5vw, 3.25rem); }
h2 { margin: 4rem 0 1.25rem; font-size: 1.5rem; }
h3 { margin: 1.75rem 0 0.5rem; font-size: 1rem; font-weight: 600; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.kind { margin-bottom: 0.5rem; font-weight: 600; }
.lead { max-width: 38rem; margin-top: 1rem; font-size: 1.25rem; line-height: 1.4; }
.quiet { color: var(--ink-2); }
header .quiet { margin-top: 0.75rem; }
.bad { color: var(--bad); font-weight: 600; }
.scroll { overflow-x: auto; }
.overview { margin-top: 2.5rem; }
table { width: 100%; border-collapse: collapse; border-block: 1px solid var(--ink); }
th, td { padding: 0.5rem 1rem 0.5rem 0; text-align: left; vertical-align: baseline; border-bottom: 1px solid var(--rule); }
thead th { border-bottom-color: var(--ink); font-size: 0.875rem; font-weight: 600; white-space: nowrap; }
tbody th { font-weight: 600; }
.overview tbody { border-bottom: 1px solid var(--ink); }
.overview td, .overview th { white-space: nowrap; }
a { color: inherit; text-decoration-color: var(--ink-2); text-underline-offset: 0.2em; }
a:hover { text-decoration-thickness: 2px; }
a:active { color: var(--ink-2); }
details { border-top: 1px solid var(--rule); }
details:last-of-type { border-bottom: 1px solid var(--rule); }
details[open] { padding-bottom: 2rem; }
summary { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; padding: 0.75rem 0; cursor: pointer; }
summary::before { content: "+"; width: 0.75rem; }
details[open] > summary::before { content: "−"; }
summary:hover { background: var(--paper-2); }
summary:active { color: var(--ink-2); }
summary .result { margin-left: auto; }
details > p { margin-bottom: 1rem; }
dl { display: grid; grid-template-columns: 10rem minmax(0, 1fr); gap: 0.375rem 1.5rem; }
dt { font-weight: 600; }
.run dt { font-weight: 400; color: var(--ink-2); }
code { font: 0.875rem/1.6 var(--code); overflow-wrap: anywhere; }
@media (max-width: 40rem) { dl { grid-template-columns: minmax(0, 1fr); gap: 0; } dd { margin-bottom: 0.75rem; } summary .result { margin-left: 1.75rem; width: 100%; } }
@media print { details { break-inside: avoid; } }
`;
