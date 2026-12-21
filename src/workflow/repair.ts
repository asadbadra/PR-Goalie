import { join } from "node:path";
import { writeTextAtomic } from "../state/atomic-file.js";
import { git, gitFiles } from "../tools/git.js";
import { type CrewContext, logHandoff, runAllChecks, type RunTirion } from "./crew-context.js";
import { repairLoop, type RepairResult } from "./fix.js";
import { isDecided, type PrRecord, type RepairRecord, RepairStopped } from "./steps.js";

/** Diagnoses a red PR, has Tirion repair it when that is worth trying, and has the repair reviewed. */
export async function repairPr(
  record: PrRecord,
  context: CrewContext,
): Promise<RepairRecord | null> {
  const { pr, sync, check, sonar } = record;
  const { checkout, crew, log } = context;
  const failures = check.filter(({ status }) => status !== "pass");
  const sonarIssues = sonar?.gate.status === "failed" ? sonar.issues : [];
  const isRed = failures.length > 0 || sonar?.gate.status === "failed";
  if (isDecided(sync) || !isRed) return null;

  const { profile, baseline, branch } = context.main();
  const { diagnosis, handoff } = await crew.diagnose({
    pr: pr.pr,
    title: context.redact(context.pullRequest(pr.pr).title),
    failures,
    sonarIssues,
    changedFiles: await gitFiles(checkout, [
      "diff", "--name-only", "-z", `refs/remotes/origin/${branch}...${sync.sha}`,
    ]),
    failingOnMain: baseline.filter(({ status }) => status !== "pass").map(({ name }) => name),
  });
  logHandoff(log, handoff);
  if (!diagnosis.repairable) return { diagnosis };
  if (failures.length === 0 && sonarIssues.length === 0) {
    return { diagnosis, stopped: "SonarQube names no issue that could be repaired" };
  }

  let result: RepairResult;
  try {
    result = await repairLoop({
      pr: pr.pr,
      checkout,
      headSha: sync.sha,
      failures,
      sonarIssues,
      protectedPaths: profile.protectedPaths,
      author: context.author,
      runChecks: (folder) => runAllChecks(folder, profile, context.redact),
      runTirion: withAdvice(context.tirionFor(pr.pr), diagnosis.advice),
    });
  } catch (error) {
    if (!(error instanceof RepairStopped)) throw error;
    return { diagnosis, stopped: error.message };
  }
  const evidence = context.redact(`${JSON.stringify(result, null, 2)}\n`);
  await writeTextAtomic(join(context.runDir, "repairs", `pr-${pr.pr}.json`), evidence);

  const { status, reason, finalChecks, stats } = result;
  const loop = { status, reason, finalChecks, stats, attempts: result.attempts.length };
  if (status !== "repaired") return { diagnosis, loop };

  const commit = await git(checkout, ["rev-parse", "HEAD"]);
  const reviewed = await crew.review({
    pr: pr.pr,
    diagnosis,
    diff: context.redact(await git(checkout, ["diff", "--no-ext-diff", sync.sha, commit])),
    stats,
    checksBefore: check,
    checksAfter: finalChecks,
  });
  if (reviewed.handoff) logHandoff(log, reviewed.handoff);
  return { diagnosis, loop, commit, review: reviewed.review };
}

/** Puts the Diagnoser's advice above the task. The task's own rules stay last. */
function withAdvice(runTirion: RunTirion, advice: string): RunTirion {
  if (advice === "") return runTirion;
  const hint = `A first look at the evidence gave this hint. It can be wrong: ${advice}`;
  return (task, checkout) => runTirion(`${hint}\n\n${task}`, checkout);
}
