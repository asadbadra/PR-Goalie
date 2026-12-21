import { agent, type ModelProvider, type OmegaApp } from "@future-agi/omega-core";
import type { QueueStatus } from "../state/queue.js";
import type { PrResult } from "../types.js";
import { ask, buildPrompt, limitText, sentencesOf, strictObject } from "./ask.js";

export interface ReportInput {
  /** The night, as YYYY-MM-DD. */
  date: string;
  results: PrResult[];
  /** The state of the queue. */
  counts: Record<QueueStatus, number>;
  /** ISO timestamps. */
  startedAt: string;
  finishedAt: string;
  budgets: { name: string; used: number; limit: number }[];
}

export interface Report {
  markdown: string;
  /** False when the report has no opening summary. */
  usedModel: boolean;
}

const VERDICTS: PrResult["verdict"][] = ["ready", "repaired", "needs-human", "outdated"];
const MAX_REASON_CHARS = 300;

export const reporterAgent = (model?: string) =>
  agent({
    id: "reporter",
    name: "Reporter",
    description: "Opens the morning report with a short summary of the night.",
    model,
    instructions: [
      "You write the opening of a morning report about pull requests that a crew worked on overnight.",
      "summary: at most five plain sentences on how the night went and what deserves attention first.",
      "Write no numbers and no pull request numbers: the tables below your text show them.",
      "Claim nothing that the data does not show.",
    ].join("\n"),
    tools: [],
    skills: [],
    output: strictObject({ summary: { type: "string", minLength: 1 } }),
  });

export async function writeReport(
  input: ReportInput,
  model: ModelProvider | undefined,
  app?: OmegaApp,
): Promise<Report> {
  const answer =
    model &&
    (await ask<{ summary: string }>(reporterAgent(model.id), reportPrompt(input), model, app));
  // Every number in the report comes from code, so a sentence with one of the model's own is dropped.
  const sentences = sentencesOf(answer?.summary ?? "").filter((sentence) => !/\d/.test(sentence));
  const summary = escapeMarkdown(limitText(sentences.join(" "), 5, 1_000));

  const sections = [
    `# PR Goalie report, night of ${input.date}`,
    summary,
    verdictSection(input.results),
    listSection("Needs a human", input.results, "needs-human"),
    listSection("Repairs made", input.results, "repaired"),
    nightSection(input),
  ];
  return {
    markdown: `${sections.filter((section) => section !== "").join("\n\n")}\n`,
    usedModel: summary !== "",
  };
}

function reportPrompt({ results, counts }: ReportInput): string {
  const totals = VERDICTS.map((verdict) => `${verdict}: ${withVerdict(results, verdict).length}`);
  const reasons = results
    .filter(({ verdict }) => verdict === "needs-human" || verdict === "repaired")
    .slice(0, 50)
    .map(({ verdict, reason }) => `${verdict}: ${reason.slice(0, MAX_REASON_CHARS)}`);
  return buildPrompt("Write the summary of this night.", {
    verdicts: [...totals, `could not be processed: ${counts.failed}`].join("\n"),
    reasons: reasons.join("\n"),
  });
}

function verdictSection(results: PrResult[]): string {
  const rows = VERDICTS.map((verdict) => {
    const prs = withVerdict(results, verdict);
    return [verdict, String(prs.length), prs.map(({ pr }) => `#${pr}`).join(", ")];
  });
  rows.push(["total", String(results.length), ""]);
  return `## Verdicts\n\n${table(["Verdict", "Count", "Pull requests"], rows)}`;
}

function listSection(title: string, results: PrResult[], verdict: PrResult["verdict"]): string {
  const rows = withVerdict(results, verdict).map(({ pr, reason, startedAt, finishedAt }) => {
    const line = reason.replace(/\s+/g, " ").trim();
    const shown = line.length > MAX_REASON_CHARS ? `${line.slice(0, MAX_REASON_CHARS)}…` : line;
    return [`#${pr}`, escapeMarkdown(shown), duration(startedAt, finishedAt)];
  });
  const body = rows.length > 0 ? table(["Pull request", "Why", "Time"], rows) : "None.";
  return `## ${title}\n\n${body}`;
}

function nightSection({ counts, startedAt, finishedAt, budgets }: ReportInput): string {
  const waiting = counts.pending + counts.in_progress;
  return [
    "## The night",
    "",
    `- Time taken: ${duration(startedAt, finishedAt)} (${startedAt} to ${finishedAt})`,
    `- Queue: ${counts.done} done, ${counts.failed} could not be processed, ${waiting} not finished`,
    ...budgets.map(({ name, used, limit }) => `- ${escapeMarkdown(name)}: ${used} of ${limit} used`),
  ].join("\n");
}

function withVerdict(results: PrResult[], verdict: PrResult["verdict"]): PrResult[] {
  return results.filter((result) => result.verdict === verdict);
}

function table(head: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n");
}

function duration(from: string, to: string): string {
  const minutes = Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
  if (Number.isNaN(minutes)) return "unknown";
  if (minutes < 1) return "under 1 min";
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** Keeps text from outside from adding headings, table cells, links or HTML to the report. */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_|<>[\]#]/g, String.raw`\$&`);
}
