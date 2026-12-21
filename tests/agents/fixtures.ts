import { scriptedModel, type ScriptedTurn } from "@future-agi/omega-core/testing";
import type { DiagnosisInput } from "../../src/agents/diagnoser.js";
import type { ReviewInput } from "../../src/agents/reviewer.js";
import type { CheckResult } from "../../src/types.js";

let nextCall = 1;

/** A turn in which the model calls tools. */
export const calls = (...tools: [name: string, args: Record<string, string | number>][]) => ({
  toolCalls: tools.map(([name, args]) => ({ id: `call-${nextCall++}`, name, arguments: args })),
});

/** A turn in which the model hands the pull request over with Omega's handoff tool. */
export const handsTo = (agent: string, payload: Record<string, string | string[]>) => ({
  toolCalls: [
    {
      id: `call-${nextCall++}`,
      name: "omega_handoff",
      arguments: { agent, reason: "see the payload", payload },
    },
  ],
});

/**
 * A model that gives these answers in turn. Objects are sent as JSON, except for tool calls. It fails
 * when asked once more.
 */
export function answers(...turns: (object | string)[]) {
  return scriptedModel({
    turns: turns.map((turn): ScriptedTurn =>
      typeof turn === "string" || turn instanceof Error || "toolCalls" in turn
        ? (turn as ScriptedTurn)
        : JSON.stringify(turn),
    ),
  });
}

export const check = (name: string, status: CheckResult["status"]): CheckResult => ({
  name,
  status,
  durationSec: 1,
  outputTail: "",
});

export const redPr: DiagnosisInput = {
  pr: 7,
  title: "Add retries",
  failures: [{ name: "lint", command: "npm run lint", outputTail: "unused variable x" }],
  sonarIssues: [
    { rule: "typescript:S1", severity: "MAJOR", file: "src/a.ts", line: 3, message: "Simplify" },
  ],
  changedFiles: ["src/a.ts"],
  failingOnMain: [],
};

export const goodDiagnosis = {
  cause: "pr-bug",
  summary: "A variable is unused.",
  repairable: true,
  advice: "Look at src/a.ts.",
};

export const repairedPr: ReviewInput = {
  pr: 7,
  diagnosis: { ...goodDiagnosis, cause: "pr-bug", evidence: [], usedModel: true },
  diff: "-const x = 1;",
  stats: { filesChanged: ["src/a.ts"], linesAdded: 0, linesRemoved: 1 },
  checksBefore: [check("lint", "fail"), check("test", "pass")],
  checksAfter: [check("lint", "pass"), check("test", "pass")],
};

export const goodReview = {
  approve: true,
  concerns: [],
  explanation: "An unused variable broke lint. It was removed.",
};
