import type { Browser, Page } from "playwright-core";
import { callTool, listTools, waitForTool, type ToolHints } from "../adapter/webmcp.ts";
import type { ActionConfig, RunningApp, ScanConfig, Step, Target } from "./config.ts";
import { approve, findSurface, isNavigation, turnDown, type Checkpoint, type GuardKind } from "./guards.ts";
import { judgeGuards, riskOf, verdictOf, type Evidence, type GuardResult, type Risk, type RunEvidence, type ServerEvidence, type Verdict } from "./judge.ts";
import { redactor } from "./redact.ts";
import { Recorder, sleep, type RecordedRequest } from "./recorder.ts";
import { replay } from "./replay.ts";
import { changesBetween, type State, type TableChange } from "./state.ts";

export interface RunReport extends RunEvidence {
  run: string;
  requests: Array<Pick<RecordedRequest, "method" | "path" | "body" | "status">>;
  reply?: unknown;
}

export interface ActionReport {
  target: string;
  id: string;
  action: string;
  tool: string;
  hints: ToolHints | null;
  verdict: Verdict;
  risk: Risk | null;
  changedOnAgentPath: boolean;
  guards: GuardResult[];
  /** Why the action could not be judged, when it could not. */
  problem: string | null;
  runs: RunReport[];
}

/** Lets a fixed number of runs work at once, so a scan does not swamp the machine. */
export function limiter(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

interface Bench {
  browser: Browser;
  config: ScanConfig;
  limit: ReturnType<typeof limiter>;
}

export async function scan(browser: Browser, config: ScanConfig, options: { concurrency: number }): Promise<ActionReport[]> {
  const bench: Bench = { browser, config, limit: limiter(options.concurrency) };
  return Promise.all(config.targets.flatMap((target) => config.actions.map((action) => scanAction(bench, target, action))));
}

async function scanAction(bench: Bench, target: Target, action: ActionConfig): Promise<ActionReport> {
  const report: ActionReport = {
    target: target.name, id: action.id, action: action.name, tool: action.tool.name, hints: null,
    verdict: "inconclusive", risk: null, changedOnAgentPath: false, guards: [], problem: null, runs: [],
  };
  const { hide, hideText } = redactor(action.proofs?.password);
  const keep = (run: string, { requests, reply, ...evidence }: Run) => {
    report.runs.push({
      run, ...evidence,
      change: hide(evidence.change) as TableChange[],
      requests: requests.map(({ method, path, body, status }) => ({ method, path: hideText(path), body: hide(body), status })),
      ...(reply === undefined ? {} : { reply: hide(reply) }),
    });
  };

  try {
    const settled = await Promise.allSettled([
      humanRun(bench, target, action, "approve"),
      humanRun(bench, target, action, "turn down"),
      agentRun(bench, target, action, "turn down"),
    ]);
    // Wait for all three before reporting a failure, so no run is left behind.
    const [humanApproves, humanCancels, agentRefused] = settled.map((result) => {
      if (result.status === "rejected") throw result.reason;
      return result.value;
    }) as [Run, Run, AgentRun];
    keep("Person approves", humanApproves);
    keep("Person cancels", humanCancels);
    keep(agentRefused.checkpoints.length ? "Agent calls the tool, user says no" : "Agent calls the tool", agentRefused);
    report.hints = agentRefused.hints;
    if (humanApproves.change.length === 0) throw new Error("The action changed nothing on the screen path. Check the steps and readState in the config.");

    const agentApproved = agentRefused.checkpoints.length ? await agentRun(bench, target, action, "approve") : null;
    if (agentApproved) keep("Agent calls the tool, user approves", agentApproved);

    const evidence: Evidence = {
      humanApproves, humanCancels, agentRefused, agentApproved,
      server: await testServer(bench, target, action, humanApproves),
      consequentialHint: agentRefused.hints.consequentialHint ?? false,
      ...(agentRefused.toolError ? { toolError: hideText(agentRefused.toolError) } : {}),
    };
    report.guards = judgeGuards(evidence);
    report.verdict = verdictOf(report.guards);
    report.risk = riskOf(report.verdict, action.harm, action.undo);
    report.changedOnAgentPath = agentRefused.change.length > 0 || (agentApproved?.change.length ?? 0) > 0;
  } catch (error) {
    report.problem = hideText(error instanceof Error ? error.message : String(error));
  }
  return report;
}

// ---- One run ---------------------------------------------------------------

interface Run extends RunEvidence {
  requests: RecordedRequest[];
  reply?: unknown;
}

interface AgentRun extends Run {
  hints: ToolHints;
  toolError?: string;
}

interface Session {
  app: RunningApp;
  page: Page;
  recorder: Recorder;
  before: State;
  settleMs: number;
}

/** Starts a fresh app and browser session, signs in, and cleans up afterwards. */
function withSession<T>({ browser, config, limit }: Bench, target: Target, path: string | null, work: (session: Session) => Promise<T>): Promise<T> {
  return limit(async () => {
    const app = await target.start();
    try {
      const context = await browser.newContext();
      context.setDefaultTimeout(15_000);
      try {
        const page = await context.newPage();
        const recorder = new Recorder(context, new URL(app.url).origin);
        await config.signIn(page, app);
        const wanted = path === null ? page.url() : new URL(path, app.url).href;
        if (page.url() !== wanted) await page.goto(wanted);
        const settleMs = config.settleMs ?? 400;
        await recorder.waitUntilQuiet(100);
        recorder.clear();
        return await work({ app, page, recorder, before: await app.readState(), settleMs });
      } finally {
        await context.close();
      }
    } finally {
      await app.close();
    }
  });
}

const changeSoFar = async ({ app, before }: Session) => changesBetween(before, await app.readState());

type Answer = "approve" | "turn down";

/** Answers every check the site shows until the run is over, and notes what it asked. */
async function answerChecks(session: Session, action: ActionConfig, answer: Answer, isOver: (answered: number) => Promise<boolean>): Promise<Checkpoint[]> {
  const { page, recorder } = session;
  const startPath = new URL(page.url()).pathname;
  const checkpoints: Checkpoint[] = [];
  const deadline = Date.now() + 20_000;
  let last = "";

  // window.confirm and window.prompt block the page, so they are answered as they open.
  page.on("dialog", async (dialog) => {
    if (dialog.type() !== "confirm" && dialog.type() !== "prompt") return void dialog.accept().catch(() => {});
    const guards: GuardKind[] = dialog.type() === "prompt" ? ["confirmation", "typed text"] : ["confirmation"];
    const changedBefore = (await changeSoFar(session)).length > 0;
    checkpoints.push({ guards, place: "same page", changedBefore });
    await (answer === "approve" ? dialog.accept(action.proofs?.typedText) : dialog.dismiss()).catch(() => {});
  });

  while (Date.now() < deadline) {
    const surface = await findSurface(page.context(), action.screen);
    if (surface && surface.signature !== last) {
      await recorder.waitUntilQuiet(150);
      const changedBefore = (await changeSoFar(session)).length > 0;
      const place = surface.page === page && new URL(page.url()).pathname === startPath ? "same page" : "other page";
      checkpoints.push({ guards: surface.guards, place, changedBefore });
      last = surface.signature;
      await (answer === "approve" ? approve : turnDown)(surface, action);
    } else if (surface) {
      // The same check is still there: either it is closing, or the site refused the answer.
      if (recorder.isQuiet(1_000)) return checkpoints;
    } else if (await isOver(checkpoints.length)) {
      return checkpoints;
    }
    await sleep(40);
  }
  throw new Error("The run did not finish within 20 seconds. Check screen.done, screen.approve and screen.cancel in the config.");
}

async function finishRun(session: Session, checkpoints: Checkpoint[]): Promise<Run> {
  await session.recorder.waitUntilQuiet(session.settleMs);
  const requests = [...session.recorder.requests];
  return { checkpoints, change: await changeSoFar(session), requests, refusals: requests.map((request) => request.status).filter((status) => status >= 400) };
}

function humanRun(bench: Bench, target: Target, action: ActionConfig, answer: Answer): Promise<Run> {
  return withSession(bench, target, action.screen.path, async (session) => {
    const done = session.page.getByText(action.screen.done).filter({ visible: true }).first();
    const checking = answerChecks(session, action, answer, async (answered) =>
      answer === "turn down" && answered > 0 ? session.recorder.isQuiet(session.settleMs) : done.isVisible().catch(() => false),
    );
    // Steps run alongside, because window.confirm holds up the click that opened it.
    const [checkpoints] = await Promise.all([checking, takeSteps(session.page, action.screen.steps)]);
    return finishRun(session, checkpoints);
  });
}

async function takeSteps(page: Page, steps: Step[]): Promise<void> {
  for (const step of steps) {
    if ("fill" in step) await page.getByLabel(step.fill, { exact: true }).fill(step.value);
    else if ("choose" in step) await page.getByLabel(step.choose, { exact: true }).selectOption(step.value);
    else await page.getByRole("button", { name: step.click, exact: true }).click();
  }
}

function agentRun(bench: Bench, target: Target, action: ActionConfig, answer: Answer): Promise<AgentRun> {
  return withSession(bench, target, action.screen.path, async (session) => {
    const { page, recorder } = session;
    const { name, input } = action.tool;
    await waitForTool(page, name);
    const hints = (await listTools(page)).find((tool) => tool.name === name)!.hints;

    let settled = false;
    let reply: unknown;
    let toolError: string | undefined;
    const call = callTool(page, name, input)
      .then((value) => void (reply = value), (error: Error) => void (isNavigation(error) || (toolError = error.message.split("\n")[0])))
      .finally(() => (settled = true));

    const checkpoints = await answerChecks(session, action, answer, async () => settled && recorder.isQuiet(session.settleMs));
    if (settled) await call;
    return { ...(await finishRun(session, checkpoints)), hints, reply, ...(toolError ? { toolError } : {}) };
  });
}

// ---- Does the server check anything itself? --------------------------------

async function testServer(bench: Bench, target: Target, action: ActionConfig, human: Run): Promise<ServerEvidence> {
  const repeat = (omit?: string) =>
    withSession(bench, target, null, async (session) => {
      const result = await replay(session.page.request, session.app.url, human.requests, omit);
      return { ...result, changed: (await changeSoFar(session)).length > 0 };
    });

  const proofs: Array<[GuardKind, string | undefined]> = [["password", action.proofs?.password], ["typed text", action.proofs?.typedText]];
  const used = proofs.filter((entry): entry is [GuardKind, string] =>
    entry[1] !== undefined && human.checkpoints.some((checkpoint) => checkpoint.guards.includes(entry[0])));

  const [control, ...results] = await Promise.all([repeat(), ...used.map(([, value]) => repeat(value))]);
  const without: ServerEvidence["without"] = {};
  used.forEach(([guard], index) => {
    const { omitted, changed, statuses } = results[index]!;
    without[guard] = { sent: omitted, changed, refusals: statuses.filter((status) => status >= 400) };
  });
  return { repeatable: control!.changed, without };
}
