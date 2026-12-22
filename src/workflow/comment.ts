import { cleanText } from "../tools/clean-text.js";
import type { RanCheck } from "../types.js";
import type { Decision } from "./decide.js";
import { flakyNotes } from "./receipt.js";
import { fenceFor } from "./repair-task.js";
import type { PrRecord, RepairRecord } from "./steps.js";

const MAX_OUTPUT_CHARS = 3_000;
const MAX_OUTPUTS = 5;

const GATE_TEXT = {
  passed: "quality gate passed",
  failed: "quality gate failed",
  none: "no quality gate",
  timeout: "not analysed",
  skipped: "gate skipped, no SONAR_PROJECT_KEY",
} as const;

/** The evidence for a verdict, as the crew's comment on the pull request. */
export function evidenceComment(
  record: PrRecord,
  decision: Decision,
  notice?: string,
  receipt?: string,
): string {
  const { checks, facts, gate, reason, verdict } = decision;
  const { diagnosis, loop, review } = record.repair ?? {};
  const repairPr = record.republish?.repairPr ?? record.publish?.repairPr;
  const sections = [
    notice === undefined ? "" : `**${inline(notice)}**`,
    `**PR Goalie: ${verdict}**`,
    inline(reason),
    facts.map((fact) => `- ${inline(fact)}`).join("\n"),
    checkTable(checks),
    ...flakyNotes(record.check).map((note) => `Flaky, counted as passing: ${inline(note)}.`),
    checks.length > 0 ? `SonarQube: ${GATE_TEXT[gate.status]}.` : "",
    diagnosis ? `Diagnosis (${diagnosis.cause}): ${inline(diagnosis.summary)}` : "",
    loop ? `Repair: ${inline(loop.reason)}. ${inline(review?.explanation ?? "")}`.trim() : "",
    review && review.concerns.length > 0
      ? `Reviewer's concerns: ${inline(review.concerns.join("; "))}`
      : "",
    record.repair ? crewSection(record.repair) : "",
    repairPr === undefined ? "" : `The crew's working copy is pull request no. ${repairPr}.`,
    ...failureOutputs(checks),
    receipt ?? "",
  ];
  // Over everything, so that no part can be forgotten.
  return cleanText(sections.filter((section) => section !== "").join("\n\n"));
}

/** Who had the pull request and why, in order, with what the Diagnoser looked at. */
function crewSection({ diagnosis, handoffs }: RepairRecord): string {
  const names = { diagnoser: "Diagnoser", reviewer: "Reviewer", fixer: "Fixer", human: "a human" };
  const { evidence } = diagnosis;
  const steps = handoffs.map(({ from, to, reason, overruled }) => {
    const rule = overruled === undefined ? "" : ` (${inline(overruled)})`;
    return `${names[from]} to ${names[to]}: ${inline(reason)}${rule}`;
  });
  if (evidence.length > 0) steps.unshift(`Diagnoser: ${inline(evidence.join("; "))}`);
  const lines = steps.map((step, index) => `${index + 1}. ${step}`);
  return ["**How the crew handled this**", "", ...lines].join("\n");
}

function checkTable(checks: RanCheck[]): string {
  if (checks.length === 0) return "";
  const rows = checks.map(
    ({ name, status, durationSec }) =>
      `| ${inline(name).replaceAll("|", String.raw`\|`)} | ${status} | ${Math.round(durationSec)} s |`,
  );
  return ["| Check | Result | Time |", "| --- | --- | --- |", ...rows].join("\n");
}

function failureOutputs(checks: RanCheck[]): string[] {
  return checks
    .filter(({ status }) => status !== "pass")
    .slice(0, MAX_OUTPUTS)
    .map(({ name, outputTail }) => {
      const output = outputTail.slice(-MAX_OUTPUT_CHARS);
      const fence = fenceFor(output);
      return [
        `<details><summary>End of the output of ${inline(name)}</summary>`,
        "",
        fence,
        output,
        fence,
        "",
        "</details>",
      ].join("\n");
    });
}

/** One line, in which nothing can open an HTML tag. */
function inline(text: string): string {
  return text.replace(/\s+/g, " ").replaceAll("<", "&lt;").trim();
}
