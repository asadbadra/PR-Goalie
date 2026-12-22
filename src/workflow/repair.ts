import { join } from "node:path";
import type { Diagnosis } from "../agents/diagnoser.js";
import type { Lesson } from "../agents/lessons.js";
import { Investigation } from "../agents/tools/investigation.js";
import { INSTALL_TIMEOUT_SEC } from "../checker/run-checks.js";
import { runCommand } from "../checker/run-command.js";
import { writeTextAtomic } from "../state/atomic-file.js";
import { git, gitFiles } from "../tools/git.js";
import type { CheckResult, Handoff } from "../types.js";
import { type CrewContext, logHandoff, runAllChecks } from "./crew-context.js";
import { repairLoop, type RepairResult } from "./fix.js";
import { checkGuardRules, collectChanges, guardRefusal } from "./guard.js";
import { recallLessons } from "./learn.js";
import {
  isDecided,
  type PrRecord,
  problemsOf,
  type RepairRecord,
  RepairStopped,
} from "./steps.js";
import { removeLocks, startBranch } from "./sync.js";

type Outcome = Pick<RepairRecord, "stopped" | "loop" | "commit" | "review" | "guard" | "refusedBy">;

interface Job {
  record: PrRecord;
  context: CrewContext;
  diagnosis: Diagnosis;
  lessons: Lesson[];
}

/** Diagnoses a red PR, has Tirion repair it when that is worth trying, and has the repair reviewed. */
export async function repairPr(
  record: PrRecord,
  context: CrewContext,
): Promise<RepairRecord | null> {
  const { pr, sync } = record;
  const { checkout, crew, log, redact } = context;
  const { failures, sonarIssues, isRed } = problemsOf(record);
  if (isDecided(sync) || !isRed) return null;

  // The checks may have left files behind, and a restart can find the checkout in any state.
  await removeLocks(checkout);
  await startBranch(checkout, sync.branch, sync.sha);
  const lessons = context.hasModel ? await recallLessons(record, context) : [];
  const { baseline, branch } = context.main();
  const base = `refs/remotes/origin/${branch}`;
  const investigation = new Investigation({
    checkout,
    base,
    head: sync.sha,
    redact,
    lessons,
    ...rerunOptions(record, context),
  });
  const { diagnosis, handoff } = await crew.diagnose(
    {
      pr: pr.pr,
      title: redact(context.pullRequest(pr.pr).title),
      failures,
      sonarIssues,
      changedFiles: await gitFiles(checkout, [
        "diff", "--name-only", "-z", `${base}...${sync.sha}`,
      ]),
      failingOnMain: baseline.filter(({ status }) => status !== "pass").map(({ name }) => name),
    },
    investigation,
  );
  logHandoff(log, handoff);
  const handoffs = [handoff];

  let outcome: Outcome = {};
  if (diagnosis.repairable && failures.length === 0 && sonarIssues.length === 0) {
    outcome = { stopped: "SonarQube names no issue that could be repaired" };
  } else if (diagnosis.repairable) {
    outcome = await repairAndReview({ record, context, diagnosis, lessons }, handoffs);
  }

  const reachedAgent = investigation.lessonsRecalled || outcome.loop !== undefined;
  const used = diagnosis.usedModel && reachedAgent ? lessons : [];
  for (const lesson of used) {
    log.event({ pr: pr.pr, step: "lesson-used", from_pr: lesson.pr, lesson: lesson.text });
  }
  return { diagnosis, handoffs, lessonsUsed: used.length, ...outcome };
}

/** One repair, and a second one when the Reviewer sends the first back. Adds the handoffs it makes. */
async function repairAndReview(job: Job, handoffs: Handoff[]): Promise<Outcome> {
  const first = await tryRepair(job);
  if (first.handoff) handoffs.push(first.handoff);
  if (first.handoff?.to !== "fixer") return first.outcome;

  const second = await tryRepair(job, first.handoff.reason);
  if (second.handoff) handoffs.push(second.handoff);
  // Without a second repair the objection to the first one stands.
  const { stopped } = second.outcome;
  return stopped === undefined ? second.outcome : { ...first.outcome, stopped };
}

/** Runs the repair loop from the synced commit, and has the result reviewed when its checks pass. */
async function tryRepair(
  job: Job,
  objection?: string,
): Promise<{ outcome: Outcome; handoff?: Handoff }> {
  const { record, context, diagnosis } = job;
  const { check, sync } = record;
  const { pr } = record.pr;
  const { checkout, redact } = context;
  const { profile } = context.main();
  const { failures, sonarIssues } = problemsOf(record);

  let result: RepairResult;
  try {
    result = await repairLoop({
      pr,
      checkout,
      headSha: sync.sha,
      failures,
      sonarIssues,
      protectedPaths: profile.protectedPaths,
      author: context.author,
      preface: prefaceOf(job, objection),
      runChecks: (folder) => runAllChecks(folder, profile, redact),
      runTirion: context.tirionFor(pr),
    });
  } catch (error) {
    if (!(error instanceof RepairStopped)) throw error;
    return { outcome: { stopped: error.message } };
  }
  const file = objection === undefined ? `pr-${pr}.json` : `pr-${pr}-sent-back.json`;
  const evidence = redact(`${JSON.stringify(result, null, 2)}\n`);
  await writeTextAtomic(join(context.runDir, "repairs", file), evidence);

  const { status, reason, attempts, finalChecks, stats } = result;
  const tried = redact(attempts.at(-1)?.tirion.summary ?? "").slice(0, 300);
  const loop = { status, reason, finalChecks, stats, attempts: attempts.length, tried };
  if (status !== "repaired") return { outcome: { loop } };

  const commit = await git(checkout, ["rev-parse", "HEAD"]);
  // The Guard's hard rules come first. A repair they refuse is never shown to the Reviewer.
  const guard = checkGuardRules(await collectChanges(checkout, sync.sha, commit));
  const refusedBy = guardRefusal(guard);
  context.log.event({
    pr,
    step: "guard",
    result: refusedBy ? "refused" : "passed",
    rule: guard.find(({ passed }) => !passed)?.rule,
    files: guard.find(({ passed }) => !passed)?.detail ?? undefined,
  });
  if (refusedBy) {
    await startBranch(checkout, sync.branch, sync.sha);
    return { outcome: { loop, guard, refusedBy } };
  }

  const { review, handoff } = await context.crew.review({
    pr,
    diagnosis,
    diff: redact(await git(checkout, ["diff", "--no-ext-diff", sync.sha, commit])),
    stats,
    checksBefore: check,
    checksAfter: finalChecks,
    objection,
    sendBackObstacle:
      objection === undefined ? context.repairObstacle() : "a repair is sent back only once",
  });
  if (handoff) logHandoff(context.log, handoff);
  return { outcome: { loop, commit, review, guard }, handoff };
}

/** What the other agents pass on to Tirion. All of it is a model's text, so it is only a hint. */
function prefaceOf({ diagnosis, lessons }: Job, objection?: string): string {
  if (!diagnosis.usedModel) return "";
  const { cause, summary, advice, evidence } = diagnosis;
  const parts = [
    `A first look at the evidence gave this hint. It can be wrong: ${cause}. ${summary} ${advice}`.trim(),
  ];
  if (evidence.length > 0) parts.push(`What was looked at: ${evidence.join("; ")}`);
  if (lessons.length > 0) {
    const lines = lessons.map(({ pr, text }) => `- From pull request ${pr}: ${text}`);
    parts.push(["Earlier repairs of the same failure. These hints can be wrong:", ...lines].join("\n"));
  }
  if (objection !== undefined) {
    parts.push(
      `An earlier repair passed the checks, but a reviewer objected. Repair it without this fault: ${objection}`,
    );
  }
  return parts.join("\n\n");
}

/** Lets the Diagnoser run a failing check again, with the check's own command and time limit. */
function rerunOptions(record: PrRecord, context: CrewContext) {
  const { sync } = record;
  const { checkout, redact } = context;
  const { failures } = problemsOf(record);
  const { checks } = context.main().profile;
  const limitSec = (name: string) =>
    checks.find((check) => check.name === name)?.timeoutSec ?? INSTALL_TIMEOUT_SEC;
  const longest = failures.map(({ name }) => limitSec(name)).sort((a, b) => b - a);

  return {
    failing: failures.map(({ name }) => name),
    rerunLimitMs: longest.slice(0, 2).reduce((sum, seconds) => sum + seconds, 0) * 1000,
    async rerun(name: string): Promise<CheckResult> {
      const failure = failures.find((check) => check.name === name);
      if (!failure) throw new Error(`${name} did not fail`);
      const outcome = await runCommand(failure.command, checkout, limitSec(name));
      await startBranch(checkout, sync.branch, sync.sha);
      const { status, durationSec, outputTail } = outcome;
      return { name, status, durationSec, outputTail: redact(outputTail) };
    },
  };
}
