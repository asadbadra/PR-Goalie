import { join } from "node:path";
import { writeTextAtomic } from "../state/atomic-file.js";
import type { Redact } from "../tools/redact.js";
import type { RanCheck } from "../types.js";
import type { Decision } from "./decide.js";
import type { GuardResult } from "./guard.js";
import type { PrRecord } from "./steps.js";

const TAIL_LINES = 20;

/** Everything a verdict rests on, for a person to check it later. */
export interface Receipt {
  pr: number;
  verdict: string;
  reason: string;
  startedAt: string;
  finishedAt: string;
  commits: { head: string; synced: string; repaired: string | null };
  checks: {
    name: string;
    command: string;
    status: string;
    exitCode: number | null;
    durationSec: number;
    outputTail: string;
  }[];
  /** Checks that failed and then passed when run again. */
  flaky: string[];
  sonar: { status: string; analysedCommit: string | null };
  diagnosis: { cause: string; summary: string; repairable: boolean; evidence: string[] } | null;
  repair: { status: string; reason: string; attempts: number; files: number; linesAdded: number; linesRemoved: number } | null;
  guard: GuardResult[];
  review: { approve: boolean; reason: string } | null;
  lessonsUsed: number;
}

/** "lint: failed 1 of 2 runs" for each check that passed when run again. */
export function flakyNotes(checks: readonly RanCheck[]): string[] {
  return checks.flatMap(({ name, flaky }) => (flaky ? [`${name}: failed ${flaky.failed} of ${flaky.runs} runs`] : []));
}

const tailOf = (text: string) => text.split("\n").slice(-TAIL_LINES).join("\n");

/** The receipt of one verdict. Pure: it reads and writes nothing. */
export function buildReceipt(record: PrRecord, decision: Decision, finishedAt: string): Receipt {
  const { pr, sync, repair } = record;
  const kept = repair?.loop?.status === "repaired" && repair.refusedBy === undefined;
  const published = kept ? record.republish : record.publish;
  const { loop, diagnosis, review } = repair ?? {};
  return {
    pr: pr.pr,
    verdict: decision.verdict,
    reason: decision.reason,
    startedAt: record.startedAt,
    finishedAt,
    commits: { head: pr.headSha, synced: sync.sha, repaired: kept ? (repair.commit ?? null) : null },
    checks: decision.checks.map(({ name, command, status, exitCode = null, durationSec, outputTail }) => ({
      name, command, status, exitCode, durationSec, outputTail: tailOf(outputTail),
    })),
    flaky: flakyNotes(record.check),
    sonar: { status: decision.gate.status === "timeout" ? "not analysed" : decision.gate.status, analysedCommit: published?.sha ?? null },
    diagnosis: diagnosis
      ? { cause: diagnosis.cause, summary: diagnosis.summary, repairable: diagnosis.repairable, evidence: diagnosis.evidence }
      : null,
    repair: loop
      ? {
          status: repair?.refusedBy ? "refused by the Guard" : loop.status,
          reason: repair?.refusedBy ?? loop.reason,
          attempts: loop.attempts,
          files: loop.stats.filesChanged.length,
          linesAdded: loop.stats.linesAdded,
          linesRemoved: loop.stats.linesRemoved,
        }
      : null,
    guard: repair?.guard ?? sync.guard ?? [],
    review: review ? { approve: review.approve, reason: review.approve ? review.explanation : review.concerns.join("; ") } : null,
    lessonsUsed: repair?.lessonsUsed ?? 0,
  };
}

const short = (sha: string | null) => (sha === null ? "none" : sha.slice(0, 12));

/** The receipt for a person to read. */
export function receiptMarkdown(receipt: Receipt): string {
  const { commits, sonar } = receipt;
  const lines = [
    `# Receipt for pull request ${receipt.pr}`,
    "",
    `- Verdict: ${receipt.verdict}: ${receipt.reason}`,
    `- From ${receipt.startedAt} to ${receipt.finishedAt}`,
    `- Commits: head ${short(commits.head)}, synced ${short(commits.synced)}, repaired ${short(commits.repaired)}`,
    `- SonarQube: ${sonar.status}${sonar.analysedCommit ? ` on ${short(sonar.analysedCommit)}` : ""}`,
  ];
  if (receipt.flaky.length > 0) lines.push(`- Flaky: ${receipt.flaky.join("; ")}`);
  if (receipt.diagnosis) lines.push(`- Diagnosis: ${receipt.diagnosis.cause}: ${receipt.diagnosis.summary}`);
  if (receipt.repair) {
    const { status, reason, attempts, files, linesAdded, linesRemoved } = receipt.repair;
    lines.push(`- Repair: ${status} after ${attempts} attempts, ${files} files, +${linesAdded} -${linesRemoved}: ${reason}`);
  }
  if (receipt.guard.length > 0) {
    const broken = receipt.guard.filter(({ passed }) => !passed).map(({ rule }) => rule);
    lines.push(`- Guard: ${broken.length === 0 ? "every rule passed" : `refused: ${broken.join("; ")}`}`);
  }
  if (receipt.review) lines.push(`- Reviewer: ${receipt.review.approve ? "approved" : "did not approve"}: ${receipt.review.reason}`);
  lines.push(`- Lessons used: ${receipt.lessonsUsed}`, "", "## Checks");
  for (const check of receipt.checks) {
    lines.push("", `### ${check.name}: ${check.status} (exit ${check.exitCode ?? "none"}, ${Math.round(check.durationSec)} s)`, "", `\`${check.command}\``, "", "```", check.outputTail, "```");
  }
  return `${lines.join("\n")}\n`;
}

/** The short form for the verdict comment: commits, checks and the gate. */
export function receiptSection(receipt: Receipt): string {
  const { commits, sonar } = receipt;
  const checks = receipt.checks.map(({ name, status, exitCode }) => `${name} ${status} (exit ${exitCode ?? "none"})`);
  return [
    "<details><summary>Receipt</summary>",
    "",
    `- Commits: head ${short(commits.head)}, synced ${short(commits.synced)}, repaired ${short(commits.repaired)}`,
    `- Checks: ${checks.join(", ") || "none run"}`,
    ...(receipt.flaky.length > 0 ? [`- Flaky: ${receipt.flaky.join("; ")}`] : []),
    `- SonarQube: ${sonar.status}${sonar.analysedCommit ? ` on ${short(sonar.analysedCommit)}` : ""}`,
    "",
    "</details>",
  ].join("\n");
}

/** Saves the receipt as JSON and Markdown, redacted. Writing it twice gives the same files. */
export async function saveReceipt(runDir: string, receipt: Receipt, redact: Redact): Promise<void> {
  const base = join(runDir, "receipts", `pr-${receipt.pr}`);
  await writeTextAtomic(`${base}.json`, redact(`${JSON.stringify(receipt, null, 2)}\n`));
  await writeTextAtomic(`${base}.md`, redact(receiptMarkdown(receipt)));
}
