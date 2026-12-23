import type { LogFields } from "../log/run-log.js";
import { cleanText } from "../tools/clean-text.js";
import { git } from "../tools/git.js";
import type { SonarHotspot, SonarIssue } from "../tools/sonar.js";
import { evidenceComment } from "./comment.js";
import { type CrewContext, describeChecks, runAllChecks } from "./crew-context.js";
import { decide } from "./decide.js";
import { checkGuardRules, collectChanges, guardRefusal } from "./guard.js";
import { rerunFailures } from "./flaky.js";
import { learnFrom } from "./learn.js";
import { buildReceipt, receiptSection, saveReceipt } from "./receipt.js";
import { repairPr } from "./repair.js";
import {
  isDecided,
  type PrRecord,
  type PrSteps,
  type PublishRecord,
  ranWithoutModel,
  RepairStopped,
  type SonarRecord,
  type StepName,
} from "./steps.js";
import { removeLocks, startBranch, syncPr } from "./sync.js";

import { GATE_SKIPPED } from "../judge/rules.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ISSUES = 100;

/** The real steps for one PR. Each logs one line when it is done. */
export function createSteps(context: CrewContext): PrSteps {
  const { checkout, github, log, redact, repo } = context;

  function logged<Value>(
    step: StepName,
    body: (record: PrRecord) => Promise<Value>,
    describe: (value: Value) => LogFields,
  ): (record: PrRecord) => Promise<Value> {
    return async (record) => {
      const from = performance.now();
      const value = await body(record);
      const seconds = Math.round((performance.now() - from) / 1000);
      log.event({ pr: record.pr.pr, step, ...describe(value), duration_sec: seconds });
      return value;
    };
  }

  async function publish({ pr, sync }: PrRecord, sha: string): Promise<PublishRecord> {
    const { branch } = sync;
    await context.push({ repo, branch, sha, checkout });
    const title = redact(cleanText(context.pullRequest(pr.pr).title));
    const number = await github.openOrUpdateRepairPr(repo, {
      branch,
      base: context.main().branch,
      title: `[nightshift] PR ${pr.pr}: ${title}`.slice(0, 256),
      body: [
        `The PR Goalie crew's working copy of #${pr.pr}, with main merged in and any repair on top.`,
        "It is here so that SonarQube analyses the result. The crew never merges it.",
        "Do not commit to this branch: the crew replaces it.",
      ].join("\n\n"),
    });
    return { sha, repairPr: number };
  }

  return {
    sync: logged(
      "sync",
      async ({ pr }) => {
        try {
          const { status, branch, emptyAgainstMain, conflictedFiles } = await syncPr({
            repoUrl: context.repoUrl,
            workdir: checkout,
            pr: pr.pr,
            headSha: pr.headSha,
            mainBranch: context.main().branch,
            author: context.author,
            runTirion: context.tirionFor(pr.pr),
          });
          const sha = await git(checkout, ["rev-parse", "HEAD"]);
          if (status !== "resolved") return { status, branch, sha, emptyAgainstMain };
          // Against the pull request's own head, so keeping the tests of both sides is allowed.
          const guard = checkGuardRules(await collectChanges(checkout, pr.headSha, sha, conflictedFiles));
          const refusedBy = guardRefusal(guard);
          const broken = guard.find(({ passed }) => !passed);
          log.event({
            pr: pr.pr, step: "guard", result: refusedBy ? "refused" : "passed", rule: broken?.rule,
            files: broken?.detail ?? undefined,
          });
          if (refusedBy === undefined) return { status, branch, sha, emptyAgainstMain, guard };
          await startBranch(checkout, branch, pr.headSha);
          return {
            status: "unresolved", branch, sha: pr.headSha, emptyAgainstMain: false, stopped: refusedBy, guard, refusedBy,
          };
        } catch (error) {
          if (!(error instanceof RepairStopped)) throw error;
          return {
            status: "unresolved",
            branch: `nightshift/pr-${pr.pr}`,
            sha: pr.headSha,
            emptyAgainstMain: false,
            stopped: error.message,
          };
        }
      },
      ({ status, emptyAgainstMain, stopped }) => ({
        result: status,
        outdated: emptyAgainstMain || undefined,
        reason: stopped,
      }),
    ),

    check: logged(
      "check",
      async ({ pr, sync }) => {
        if (isDecided(sync)) return [];
        await removeLocks(checkout);
        await startBranch(checkout, sync.branch, sync.sha);
        const { profile } = context.main();
        const checks = await runAllChecks(checkout, profile, redact);
        return rerunFailures(checks, {
          pr: pr.pr,
          checkout,
          profile,
          reruns: context.checkReruns ?? 0,
          deadline: context.deadline?.() ?? Number.POSITIVE_INFINITY,
          now: context.now ?? Date.now,
          redact,
          log,
          reset: () => startBranch(checkout, sync.branch, sync.sha),
        });
      },
      describeChecks,
    ),

    publish: logged(
      "publish",
      async (record) =>
        isDecided(record.sync) ? null : publish(record, record.sync.sha),
      describePublished,
    ),

    sonar: logged("sonar", ({ pr, publish }) => readSonar(context, pr.pr, publish), describeSonar),

    repair: logged(
      "repair",
      (record) => repairPr(record, context),
      (repair) => ({
        result: repair ? (repair.loop?.status ?? "not-repaired") : "not-needed",
        cause: repair?.diagnosis.cause,
        approved: repair?.review?.approve,
        without_model: (repair && ranWithoutModel(repair)) || undefined,
        reason: repair?.stopped ?? repair?.loop?.reason,
      }),
    ),

    republish: logged(
      "republish",
      async (record) =>
        record.repair?.commit === undefined ? null : publish(record, record.repair.commit),
      describePublished,
    ),

    resonar: logged(
      "resonar",
      ({ pr, republish }) => readSonar(context, pr.pr, republish),
      describeSonar,
    ),

    verdict: logged(
      "verdict",
      async (record) => {
        const { pr, startedAt, repair } = record;
        const created = Date.parse(context.pullRequest(pr.pr).createdAt);
        const decision = decide(record, {
          baseline: context.main().baseline,
          prAgeDays: Math.max(0, Math.floor((Date.now() - created) / DAY_MS)) || 0,
        });
        const finishedAt = new Date().toISOString();
        const receipt = buildReceipt(record, decision, finishedAt);
        await saveReceipt(context.runDir, receipt, redact);
        const comment = redact(evidenceComment(record, decision, context.notice, receiptSection(receipt)));
        await github.upsertComment(repo, pr.pr, "verdict", comment);
        await github.setVerdictLabel(repo, pr.pr, decision.verdict);
        await learnFrom(record, context);
        return {
          pr: pr.pr,
          verdict: decision.verdict,
          reason: redact(decision.reason),
          checks: decision.checks,
          startedAt,
          finishedAt,
          ...(repair && {
            handoffs: repair.handoffs.map((handoff) => ({
              ...handoff,
              reason: redact(handoff.reason),
            })),
            lessonsUsed: repair.lessonsUsed,
            withoutModel: ranWithoutModel(repair),
          }),
        };
      },
      ({ verdict, reason }) => ({ result: verdict, reason }),
    ),
  };
}

/** A result that cannot be read counts as "not analysed", so it cannot cost the PR its verdict. */
async function readSonar(
  { sonar, projectKey, log, github, repo }: CrewContext,
  pr: number,
  published: PublishRecord | null,
): Promise<SonarRecord | null> {
  if (published === null) return null;
  // Without a project there is no gate to wait for. Marked skipped, so it can never count as passed.
  if (projectKey === null) return { gate: { status: "skipped", failedConditions: [] }, issues: [] };
  const { repairPr: number, sha } = published;
  const notAnalysed: SonarRecord = { gate: { status: "timeout", failedConditions: [] }, issues: [] };
  try {
    // A push that changes no file, such as the same merge made on a later night, is not analysed anew.
    const sameContent = async (analysedSha: string): Promise<boolean> =>
      (await github.getTreeSha(repo, analysedSha)) === (await github.getTreeSha(repo, sha));
    const analysis = await sonar.waitForAnalysis(projectKey, number, sha, { sameContent });
    if (analysis.status === "timeout") return notAnalysed;
    const gate = await sonar.getGate(projectKey, number);
    const issues = await sonar.getIssues(projectKey, number);
    const hotspots = await sonar.getHotspots(projectKey, number);
    const open = hotspots.filter(({ status }) => status === "TO_REVIEW").map(hotspotAsIssue);
    return { gate, issues: [...issues, ...open].slice(0, MAX_ISSUES) };
  } catch (error) {
    log.event({ pr, step: "sonar-error", error: String(error) });
    return notAnalysed;
  }
}

function hotspotAsIssue({ rule, file, line, message }: SonarHotspot): SonarIssue {
  return { rule, file, line, severity: "HOTSPOT", message: `Security hotspot: ${message}` };
}

function describePublished(published: PublishRecord | null): LogFields {
  return published ? { result: "pushed", repair_pr: published.repairPr } : { result: "skipped" };
}

function describeSonar(sonar: SonarRecord | null): LogFields {
  if (sonar === null) return { result: "skipped" };
  const { status } = sonar.gate;
  if (status === "skipped") return { result: "skipped", reason: GATE_SKIPPED };
  return { result: status === "timeout" ? "not-analysed" : status, issues: sonar.issues.length };
}
