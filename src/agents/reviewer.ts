import { agent, type ModelProvider } from "@future-agi/omega-core";
import type { CheckResult, Handoff } from "../types.js";
import { ask, buildPrompt, headOf, limitText, type MakeApp, strictObject } from "./ask.js";
import type { Diagnosis } from "./diagnoser.js";

export interface ReviewInput {
  pr: number;
  diagnosis: Diagnosis;
  /** The change the Fixer made. */
  diff: string;
  stats: { filesChanged: string[]; linesAdded: number; linesRemoved: number };
  checksBefore: CheckResult[];
  checksAfter: CheckResult[];
  /** What the Reviewer objected to in the repair before this one. */
  objection?: string;
  /** Why this repair cannot go back to the Fixer. Absent when it can. */
  sendBackObstacle?: string;
}

export interface Review {
  /** False means a human has to look. It can never make a red result green. */
  approve: boolean;
  concerns: string[];
  /** Plain language for the pull request comment, four sentences at most. */
  explanation: string;
  /** Whom the model wanted to hand the repair to, when it did not approve. */
  requested?: Handoff["to"];
  usedModel: boolean;
}

/** What the Reviewer says, in its handoff or in its answer. */
type Opinion = Pick<Review, "concerns" | "explanation">;

const MAX_DIFF_CHARS = 40_000;
const MAX_CONCERNS = 5;

const OPINION = {
  concerns: { type: "array", items: { type: "string" } },
  explanation: { type: "string", minLength: 1 },
};

export const reviewerAgent = (model?: string) =>
  agent({
    id: "reviewer",
    name: "Reviewer",
    description: "Checks a repair before it is shown to anyone, and can only veto it.",
    model,
    instructions: [
      "You review a repair that a coding tool made to a pull request. Its checks already pass.",
      "Do not approve a repair that hides the problem instead of fixing it, weakens or skips a test,",
      "switches off a rule, changes behaviour that has nothing to do with the failure, or looks unsafe.",
      "If part of the diff was cut and you cannot judge the rest, do not approve.",
      "To approve, answer with the JSON. Otherwise use omega_handoff: to the fixer when another try could",
      "put it right, with concerns that say what is wrong, or to a human when it needs a person.",
      "concerns: one short sentence each, or an empty list.",
      "explanation: at most four plain sentences for the pull request's author: what was wrong and what changed.",
    ].join("\n"),
    tools: [],
    skills: [],
    handoffs: ["fixer", "human"],
    handoffPolicies: ["fixer", "human"].map((toAgentId) => ({
      toAgentId,
      inputSchema: strictObject(OPINION),
    })),
    output: strictObject({ approve: { type: "boolean" }, ...OPINION }),
  });

export async function review(
  input: ReviewInput,
  model: ModelProvider | undefined,
  makeApp?: MakeApp,
): Promise<Review> {
  const plain = { explanation: describeRepair(input), usedModel: false };
  // Decided here and not by the model: a repair that did not work is never approved.
  const failing = input.checksAfter.filter(({ status }) => status !== "pass");
  if (failing.length > 0) {
    return { ...plain, approve: false, concerns: [`still failing: ${namesOf(failing)}`] };
  }
  if (input.checksAfter.length === 0) {
    return { ...plain, approve: false, concerns: ["no checks were run after the repair"] };
  }

  const reply =
    model &&
    (await ask<Opinion & { approve: boolean }, Opinion>(
      reviewerAgent(model.id),
      reviewPrompt(input),
      model,
      { makeApp },
    ));
  const opinion = reply?.handoff?.payload ?? reply?.answer;
  if (!opinion) return { ...plain, approve: true, concerns: ["not reviewed by the model"] };
  const approve = reply?.answer?.approve === true;
  const concerns = opinion.concerns
    .slice(0, MAX_CONCERNS)
    .map((concern) => limitText(concern, 2, 300))
    .filter((concern) => concern !== "");
  if (!approve && concerns.length === 0) concerns.push("the Reviewer gave no reason");
  return {
    approve,
    concerns,
    explanation: limitText(opinion.explanation, 4, 800),
    ...(!approve && { requested: reply?.handoff?.to === "fixer" ? "fixer" : "human" }),
    usedModel: true,
  };
}

function reviewPrompt(input: ReviewInput): string {
  const { pr, diagnosis, diff, stats, checksBefore, checksAfter, objection } = input;
  const states = (checks: CheckResult[]) =>
    checks.map(({ name, status }) => `${name}: ${status}`).join("\n");
  const task = [
    `Review the repair of pull request ${pr}. It adds ${stats.linesAdded} lines and removes ${stats.linesRemoved}.`,
    input.sendBackObstacle === undefined
      ? "It can go back to the fixer once."
      : "It cannot go back to the fixer: approve it, or hand it to a human.",
  ];
  return buildPrompt(
    task.join("\n"),
    {
      ...(objection !== undefined && { "your objection to the repair before this one": objection }),
      diagnosis: `${diagnosis.cause}: ${diagnosis.summary}`,
      "checks before": states(checksBefore),
      "checks after": states(checksAfter),
      "changed files": stats.filesChanged.slice(0, 100).join("\n"),
      diff: headOf(diff, MAX_DIFF_CHARS),
    },
  );
}

function describeRepair({ stats, checksAfter }: ReviewInput): string {
  const { filesChanged, linesAdded, linesRemoved } = stats;
  const size = `The crew changed ${filesChanged.length} file(s), adding ${linesAdded} and removing ${linesRemoved} line(s).`;
  const passing = checksAfter.filter(({ status }) => status === "pass");
  return passing.length > 0 ? `${size} Now passing: ${namesOf(passing)}.` : size;
}

function namesOf(checks: CheckResult[]): string {
  return checks.map(({ name }) => name).join(", ");
}
