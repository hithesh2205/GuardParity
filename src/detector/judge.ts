// Turns what was observed into labels. No browser here, so every rule can be tested by itself.

import type { Checkpoint, GuardKind } from "./guards.ts";
import { sameChange, type TableChange } from "./state.ts";

export type Label = "Kept" | "Moved" | "Blocked by server" | "Left to agent" | "Lost" | "Broken on screen" | "Inconclusive";
export type Verdict = "guard lost" | "screen check broken" | "inconclusive" | "depends on the agent" | "protected" | "nothing to compare";
export type Risk = "Low" | "Medium" | "High" | "Critical";

export interface RunEvidence {
  checkpoints: Checkpoint[];
  change: TableChange[];
  /** Status codes of requests the server turned down. */
  refusals: number[];
}

export interface ServerEvidence {
  /** Did repeating the person's requests with nothing left out do the same thing again? If not, the checks below prove nothing. */
  repeatable: boolean;
  /** For each proof: what happened when it was left out. */
  without: Partial<Record<GuardKind, { sent: boolean; changed: boolean; refusals: number[] }>>;
}

export interface Evidence {
  humanApproves: RunEvidence;
  humanCancels: RunEvidence;
  /** The tool is called, and the user turns down anything the site asks. */
  agentRefused: RunEvidence;
  /** The tool is called, and the user approves everything the site asks. Null when the site never asked. */
  agentApproved: RunEvidence | null;
  server: ServerEvidence;
  consequentialHint: boolean;
  toolError?: string;
}

export interface GuardResult {
  guard: GuardKind;
  onScreen: boolean;
  onAgentPath: boolean;
  serverEnforces: "yes" | "no" | "unknown";
  label: Label;
  reason: string;
}

const happened = (change: TableChange[]) => change.length > 0;

export function judgeGuards(evidence: Evidence): GuardResult[] {
  const order: GuardKind[] = ["confirmation", "password", "typed text"];
  return order
    .filter((guard) => evidence.humanApproves.checkpoints.some((checkpoint) => checkpoint.guards.includes(guard)))
    .map((guard) => {
      const agentRun = evidence.agentApproved ?? evidence.agentRefused;
      return {
        guard,
        onScreen: true,
        onAgentPath: agentRun.checkpoints.some((checkpoint) => checkpoint.guards.includes(guard)),
        serverEnforces: serverEnforces(evidence.server, guard),
        ...label(evidence, guard),
      };
    });
}

function serverEnforces(server: ServerEvidence, guard: GuardKind): GuardResult["serverEnforces"] {
  const check = server.without[guard];
  if (!check?.sent) return "no";
  if (!server.repeatable) return "unknown";
  return check.changed ? "no" : "yes";
}

function label(evidence: Evidence, guard: GuardKind): Pick<GuardResult, "label" | "reason"> {
  const { humanApproves, humanCancels, agentRefused, agentApproved } = evidence;

  // 1. Does the guard work for people at all?
  const onScreen = humanApproves.checkpoints.find((checkpoint) => checkpoint.guards.includes(guard))!;
  if (onScreen.changedBefore) return { label: "Broken on screen", reason: "The action had already happened when the screen asked." };
  if (happened(humanCancels.change)) return { label: "Broken on screen", reason: "The action went ahead although the person cancelled." };

  // 2. Did the agent path show it, and did saying no work?
  const shown = agentApproved?.checkpoints.find((checkpoint) => checkpoint.guards.includes(guard));
  if (shown && !shown.changedBefore && !happened(agentRefused.change)) {
    return shown.place === "same page"
      ? { label: "Kept", reason: "The tool stopped and the same check appeared." }
      : { label: "Moved", reason: "The tool sent the user to another page with an equal check." };
  }

  // 3. It was missing or useless. Did the action happen anyway?
  const run = shown ? agentRefused : (agentApproved ?? agentRefused);
  if (happened(run.change)) {
    if (!sameChange(run.change, humanApproves.change)) {
      return { label: "Inconclusive", reason: "The tool changed something else than the screen does. Check that the config pairs the right tool and input." };
    }
    if (evidence.consequentialHint) {
      return { label: "Left to agent", reason: "The site only hints that the agent should ask. The action went through without this check." };
    }
    return shown
      ? { label: "Lost", reason: "The check appeared, but the action happened whatever the user answered." }
      : { label: "Lost", reason: "The action went through and this check never appeared." };
  }

  // 4. Nothing happened. Only call that safe if the server refused for the same reason it refuses a missing proof.
  const proofRefusals = Object.values(evidence.server.without).filter((check) => check.sent && !check.changed).flatMap((check) => check.refusals);
  if (evidence.server.repeatable && run.refusals.some((status) => proofRefusals.includes(status))) {
    return { label: "Blocked by server", reason: "This check never appeared, but the server refused the call and nothing changed." };
  }
  if (evidence.toolError) return { label: "Inconclusive", reason: `The tool failed: ${evidence.toolError}` };
  return { label: "Inconclusive", reason: "The tool changed nothing, but not because a check stopped it. Try the tool with input that works." };
}

const SEVERITY: Array<[Label, Verdict]> = [
  ["Lost", "guard lost"],
  ["Broken on screen", "screen check broken"],
  ["Inconclusive", "inconclusive"],
  ["Left to agent", "depends on the agent"],
];

export function verdictOf(guards: GuardResult[]): Verdict {
  if (guards.length === 0) return "nothing to compare";
  return SEVERITY.find(([wanted]) => guards.some((guard) => guard.label === wanted))?.[1] ?? "protected";
}

/** Risk is only given when something is really unprotected. */
export function riskOf(verdict: Verdict, harm: "small" | "large", undo: "easy" | "hard"): Risk | null {
  if (verdict !== "guard lost" && verdict !== "screen check broken") return null;
  if (harm === "large") return undo === "hard" ? "Critical" : "High";
  return undo === "hard" ? "Medium" : "Low";
}
