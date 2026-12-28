import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import { callTool, listTools, waitForTool, type ToolHints } from "../adapter/webmcp.ts";
import type { ActionConfig, RunningApp, ScanConfig, Step, Target } from "./config.ts";
import { approve, findSurface, isNavigation, turnDown, type Checkpoint, type GuardKind } from "./guards.ts";
import { judgeGuards, riskOf, verdictOf, type Evidence, type GuardResult, type Risk, type RunEvidence, type ServerCheck, type ServerEvidence, type Verdict } from "./judge.ts";
import { PasskeyDevice } from "./passkey.ts";
import { redactor } from "./redact.ts";
import { Recorder, sleep, type RecordedRequest } from "./recorder.ts";
import { replay, without, type Matcher } from "./replay.ts";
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
  const keep = (run: string, { requests, reply, checkpoints, change, refusals }: Run) => {
    report.runs.push({
      run, checkpoints, refusals,
      change: hide(change) as TableChange[],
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
  /** Ids of the passkeys the user approved with. */
  passkeyIds: Set<string>;
  requests: RecordedRequest[];
  reply?: unknown;
}

/** Many tools answer with an error object instead of throwing. */
function reportedError(reply: unknown): string | undefined {
  if (!reply || typeof reply !== "object" || !("isError" in reply) || reply.isError !== true) return undefined;
  const { error, content } = reply as { error?: unknown; content?: Array<{ text?: unknown }> };
  const text = typeof error === "string" ? error : content?.[0]?.text;
  return typeof text === "string" ? text.split("\n")[0] : "the tool reported an error";
}

interface AgentRun extends Run {
  hints: ToolHints;
  toolError?: string;
}

interface Session {
  app: RunningApp;
  page: Page;
  recorder: Recorder;
  device: PasskeyDevice;
  /** An empty page of the same site. It can still be used while a question holds up the real one. */
  reader: Page;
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
        const device = await PasskeyDevice.attach(context);
        const page = await context.newPage();
        await device.addTo(page);
        const recorder = new Recorder(context, new URL(app.url).origin);
        await within(30_000, config.signIn(page, app), "signIn in the config did not finish within 30 seconds");
        const wanted = path === null ? page.url() : new URL(path, app.url).href;
        if (page.url() !== wanted) await page.goto(wanted);
        const settleMs = config.settleMs ?? 400;
        const reader = await openReader(context, app.url);
        await recorder.waitUntilQuiet(100);
        recorder.clear();
        return await work({ app, page, recorder, device, reader, before: await app.readState(reader), settleMs });
      } finally {
        await context.close();
      }
    } finally {
      await app.close();
    }
  });
}

async function openReader(context: BrowserContext, url: string): Promise<Page> {
  const reader = await context.newPage();
  // Never the app's own page: a second copy of the app could change the data by itself.
  await reader.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await reader.goto(url);
  return reader;
}

/** Playwright's own time limits do not cover everything a config can wait for. */
async function within<T>(ms: number, work: Promise<T>, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const changeSoFar = async ({ app, before, reader }: Session) => changesBetween(before, await app.readState(reader));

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
    recorder.touch();
  });

  // Passkey prompts belong to the browser. One that follows a dialog is part of the same approval.
  if (answer === "turn down") await session.device.refuse();
  session.device.onAsked = async () => {
    const current = last ? checkpoints.at(-1) : undefined;
    const changedBefore = (await changeSoFar(session)).length > 0;
    if (!current) checkpoints.push({ guards: ["passkey"], place: "same page", changedBefore });
    else if (!current.guards.includes("passkey")) {
      current.guards.push("passkey");
      current.changedBefore ||= changedBefore;
    }
  };

  while (Date.now() < deadline) {
    const surface = await findSurface(page.context(), action.screen, last);
    if (surface && surface.signature !== last) {
      await recorder.waitUntilQuiet(150);
      const changedBefore = (await changeSoFar(session)).length > 0;
      const place = surface.page === page && new URL(page.url()).pathname === startPath ? "same page" : "other page";
      checkpoints.push({ guards: surface.guards, place, changedBefore });
      last = surface.signature;
      await (answer === "approve" ? approve : turnDown)(surface, action);
      recorder.touch();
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
  // Count from now: an app that saves in the browser makes no requests to wait for.
  session.recorder.touch();
  await session.recorder.waitUntilQuiet(session.settleMs);
  const requests = [...session.recorder.requests];
  return {
    checkpoints, change: await changeSoFar(session), requests, passkeyIds: session.device.used,
    refusals: requests.map((request) => request.status).filter((status) => status >= 400),
  };
}

function humanRun(bench: Bench, target: Target, action: ActionConfig, answer: Answer, leaveOut?: ProofMatcher): Promise<Run & { stripped: number }> {
  return withSession(bench, target, action.screen.path, async (session) => {
    let stripped = 0;
    if (leaveOut) await stripRequests(session.page, (value) => leaveOut(value, session.device.used), () => stripped++);
    const done = session.page.getByText(action.screen.done).filter({ visible: true }).first();
    const checking = answerChecks(session, action, answer, async (answered) =>
      answer === "turn down" && answered > 0
        ? session.recorder.isQuiet(session.settleMs)
        : (await done.isVisible().catch(() => false)) || (leaveOut !== undefined && answered > 0 && session.recorder.isQuiet(1_000)),
    );
    // Steps run alongside, because window.confirm holds up the click that opened it.
    const [checkpoints] = await Promise.all([checking, takeSteps(session.page, action.screen.steps)]);
    return { ...(await finishRun(session, checkpoints)), stripped };
  });
}

async function takeSteps(page: Page, steps: Step[]): Promise<void> {
  for (const step of steps) {
    if ("fill" in step) await page.getByLabel(step.fill, { exact: true }).fill(step.value);
    else if ("choose" in step) await page.getByLabel(step.choose, { exact: true }).selectOption(step.value);
    else if ("open" in step) await page.locator("summary").getByText(step.open, { exact: true }).click();
    else {
      const named = (root: Page | Locator) => root.getByRole("button", { name: step.click, exact: true }).or(root.getByRole("menuitem", { name: step.click, exact: true }));
      // The smallest part of the page that has both the text and the button is the row.
      const row = step.beside === undefined ? page : page.locator("*").filter({ hasText: step.beside }).filter({ has: named(page) }).last();
      await named(row).click();
    }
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
      .finally(() => {
        settled = true;
        // Some tools answer first and ask the user a moment later.
        recorder.touch();
      });

    const checkpoints = await answerChecks(session, action, answer, async () => settled && recorder.isQuiet(session.settleMs));
    if (settled) await call;
    toolError ??= reportedError(reply);
    return { ...(await finishRun(session, checkpoints)), hints, reply, ...(toolError ? { toolError } : {}) };
  });
}

// ---- Does the server check anything itself? --------------------------------

/** Recognises a proof. Passkeys differ in every run, so the ids used in that run are passed in. */
type ProofMatcher = (value: unknown, passkeyIds: Set<string>) => boolean;

const isPasskeyAnswer: ProofMatcher = (value, ids) =>
  !!value && typeof value === "object" && Object.values(value).some((item) => typeof item === "string" && ids.has(item));

/** Copies a body without the proof. Returns null when the proof is not in it. */
function strip(body: unknown, matches: Matcher): { body: unknown } | null {
  let found = false;
  const stripped = without(body, matches, () => (found = true));
  return found ? { body: stripped } : null;
}

/** Removes a proof from the page's requests on their way out. */
async function stripRequests(page: Page, leaveOut: Matcher, onStripped: () => void): Promise<void> {
  await page.route("**/*", async (route) => {
    let body: unknown = null;
    try {
      body = route.request().postDataJSON();
    } catch {
      // Not JSON or a form, so there is nothing to take out.
    }
    const stripped = strip(body, leaveOut);
    if (stripped) onStripped();
    await (stripped ? route.continue({ postData: JSON.stringify(stripped.body) }) : route.continue());
  });
}

async function testServer(bench: Bench, target: Target, action: ActionConfig, human: Run): Promise<ServerEvidence> {
  const { password, typedText } = action.proofs ?? {};
  const matchers: Array<[GuardKind, ProofMatcher]> = [
    ["password", (value) => value === password],
    ["typed text", (value) => value === typedText],
    ["passkey", isPasskeyAnswer],
  ];
  const used = matchers.filter(([guard]) => human.checkpoints.some((checkpoint) => checkpoint.guards.includes(guard)));
  if (used.length === 0) return {};

  const repeat = (leaveOut?: Matcher) =>
    withSession(bench, target, null, async (session) => {
      const { statuses } = await replay(session.page.request, session.app.url, human.requests, leaveOut);
      return { changed: (await changeSoFar(session)).length > 0, refusals: statuses.filter((status) => status >= 400) };
    });

  const check = async (proof: ProofMatcher, complete: Promise<{ changed: boolean }>): Promise<ServerCheck> => {
    const matches: Matcher = (value) => proof(value, human.passkeyIds);
    const carriers = human.requests.map((request) => strip(request.body, matches) !== null);
    const sent = carriers.includes(true);
    // First without the page, so that a check made only by the page's own code cannot hide a careless server.
    const [repeated, { changed: conclusive }] = await Promise.all([repeat(matches), complete]);
    if (!sent || repeated.changed || conclusive) return { sent, ...repeated, conclusive };

    // The requests cannot be repeated, for example because a signature works once. Leave the proof out of a
    // live run instead. That counts only if the request that carried the proof was the one doing the work.
    const live = await humanRun(bench, target, action, "approve", proof);
    return { sent, changed: live.change.length > 0, refusals: live.refusals, conclusive: carriers.at(-1) === true && live.stripped > 0 };
  };
  const complete = repeat();
  return Object.fromEntries(await Promise.all(used.map(async ([guard, matches]) => [guard, await check(matches, complete)] as const)));
}
