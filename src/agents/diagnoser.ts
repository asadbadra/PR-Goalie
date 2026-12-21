import { agent, type ModelProvider, type OmegaApp } from "@future-agi/omega-core";
import type { SonarIssue } from "../tools/sonar.js";
import { ask, buildPrompt, headOf, limitText, strictObject, tailOf } from "./ask.js";

const CAUSES = [
  "pr-bug",
  "main-broken",
  "flaky",
  "environment",
  "quality-gate",
  "unknown",
] as const;
export type Cause = (typeof CAUSES)[number];

export interface FailingCheck {
  name: string;
  command: string;
  outputTail: string;
}

export interface DiagnosisInput {
  pr: number;
  title: string;
  failures: FailingCheck[];
  sonarIssues: SonarIssue[];
  /** The files the pull request changed. */
  changedFiles: string[];
  /** The names of the checks that fail on main. */
  failingOnMain: string[];
}

export interface Diagnosis {
  cause: Cause;
  /** For a human, two sentences at most. */
  summary: string;
  /** Whether the Fixer should try. */
  repairable: boolean;
  /** What the Fixer should look at, or an empty string. It is a model's text, so treat it as a hint only. */
  advice: string;
  usedModel: boolean;
}

const NEVER_REPAIRABLE: readonly Cause[] = ["main-broken", "environment"];
const MAX_OUTPUT_CHARS = 4_000;
const MAX_LISTED = 100;

export const diagnoserAgent = (model?: string) =>
  agent({
    id: "diagnoser",
    name: "Diagnoser",
    description: "Finds out why a pull request is red and whether a repair is worth trying.",
    model,
    instructions: [
      "You diagnose pull requests whose checks or SonarQube result are red.",
      "Choose the cause:",
      "- pr-bug: the pull request's own change broke something.",
      "- main-broken: the main branch is broken in the same way.",
      "- flaky: the failure looks random, such as a race or a timing problem.",
      "- environment: the machine, the network, a missing service or a missing credential is at fault.",
      "- quality-gate: the checks pass and only SonarQube objects.",
      "- unknown: the evidence does not show the cause.",
      "summary: at most two plain sentences for a human.",
      "repairable: true only if a small code change in this repository could fix it.",
      "advice: where the repair should look, or an empty string.",
    ].join("\n"),
    tools: [],
    skills: [],
    output: strictObject({
      cause: { type: "string", enum: [...CAUSES] },
      summary: { type: "string", minLength: 1 },
      repairable: { type: "boolean" },
      advice: { type: "string" },
    }),
  });

export async function diagnose(
  input: DiagnosisInput,
  model: ModelProvider | undefined,
  app?: OmegaApp,
): Promise<Diagnosis> {
  // One check that main fails too is enough: no repair of this pull request can turn it green.
  const broken = input.failures.filter(({ name }) => input.failingOnMain.includes(name));
  if (broken.length > 0) {
    return {
      cause: "main-broken",
      summary: `Also failing on main: ${namesOf(broken)}.`,
      repairable: false,
      advice: "",
      usedModel: false,
    };
  }

  const answer =
    model &&
    (await ask<Omit<Diagnosis, "usedModel">>(
      diagnoserAgent(model.id),
      diagnosisPrompt(input),
      model,
      app,
    ));
  if (!answer) {
    return {
      cause: "unknown",
      summary: `${describeRed(input)} No model diagnosis was available.`,
      repairable: true,
      advice: "",
      usedModel: false,
    };
  }
  const repairable = answer.repairable && !NEVER_REPAIRABLE.includes(answer.cause);
  return {
    cause: answer.cause,
    summary: limitText(answer.summary, 2, 400),
    repairable,
    advice: repairable ? limitText(answer.advice, 10, 1_000) : "",
    usedModel: true,
  };
}

function diagnosisPrompt(input: DiagnosisInput): string {
  const { pr, title, failures, sonarIssues, changedFiles } = input;
  const checks = failures.map(
    ({ name, command, outputTail }) =>
      `Check: ${name}\nCommand: ${command}\nEnd of its output:\n${tailOf(outputTail, MAX_OUTPUT_CHARS)}`,
  );
  const issues = sonarIssues
    .slice(0, MAX_LISTED)
    .map(({ rule, file, line, message }) => `${rule} at ${file}:${line ?? "-"}: ${message}`);
  return buildPrompt(
    `Diagnose pull request ${pr}. None of its failing checks fail on main.`,
    {
      title: headOf(title, 300),
      "failing checks": checks.slice(0, 10).join("\n\n"),
      "SonarQube issues": issues.join("\n"),
      "changed files": changedFiles.slice(0, MAX_LISTED).join("\n"),
    },
  );
}

function describeRed({ failures, sonarIssues }: DiagnosisInput): string {
  if (failures.length > 0) return `Failing: ${namesOf(failures)}.`;
  return `The checks pass, and SonarQube lists ${sonarIssues.length} issue(s).`;
}

function namesOf(checks: FailingCheck[]): string {
  return checks.map(({ name }) => name).join(", ");
}
