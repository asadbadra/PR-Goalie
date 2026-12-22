import { type GateEvidence, judge, type Judgement } from "../judge/rules.js";
import type { RanCheck } from "../types.js";
import { isDecided, type PrRecord, type SonarRecord } from "./steps.js";

export interface Decision extends Judgement {
  /** The checks the verdict is about: after the repair when it worked, else before it. */
  checks: RanCheck[];
  gate: GateEvidence;
}

/** The Judge's verdict, turned into `needs-human` when the evidence has a gap the Judge cannot see. */
export function decide(
  record: PrRecord,
  { baseline, prAgeDays }: { baseline: RanCheck[]; prAgeDays: number },
): Decision {
  const { sync, repair } = record;
  const loop = repair?.loop;
  const refusedBy = sync.refusedBy ?? repair?.refusedBy;
  // A refused repair was not kept, so the verdict is about the pull request as it was.
  const repaired = loop?.status === "repaired" && refusedBy === undefined;
  const checks = repaired ? loop.finalChecks : record.check;
  const gate = gateOf(record, repaired ? record.resonar : record.sonar);

  const judgement = judge({
    baseline,
    checks,
    sync: sync.status,
    gate,
    prAgeDays,
    emptyAgainstMain: sync.emptyAgainstMain,
    ...(loop && {
      repair: {
        ...loop.stats,
        attempts: loop.attempts,
        filesChanged: loop.stats.filesChanged.length,
        linesChanged: loop.stats.linesAdded + loop.stats.linesRemoved,
        gaveUp: loop.status === "gave-up",
      },
    }),
  });
  if (judgement.verdict === "outdated") return { ...judgement, checks, gate };
  if (refusedBy !== undefined) {
    return { verdict: "needs-human", reason: refusedBy, facts: judgement.facts, checks, gate };
  }

  const objections = findObjections(record, checks, judgement);
  if (objections.length === 0) return { ...judgement, checks, gate };
  const reasons = judgement.verdict === "needs-human" ? [judgement.reason] : [];
  return {
    verdict: "needs-human",
    reason: [...objections, ...reasons].join("; "),
    facts: judgement.facts,
    checks,
    gate,
  };
}

function gateOf(record: PrRecord, sonar: SonarRecord | null): GateEvidence {
  if (isDecided(record.sync)) return { status: "none", failedConditions: [] };
  return sonar?.gate ?? { status: "timeout", failedConditions: [] };
}

function findObjections(record: PrRecord, checks: RanCheck[], judgement: Judgement): string[] {
  const { sync, repair } = record;
  const objections: string[] = [];
  if (sync.stopped !== undefined) objections.push(sync.stopped);
  if (repair?.stopped !== undefined) objections.push(repair.stopped);
  if (repair?.review?.approve === false) {
    objections.push(`the Reviewer vetoed the repair: ${repair.review.concerns.join("; ")}`);
  }
  if (repair?.loop?.status === "rejected" && judgement.verdict !== "needs-human") {
    objections.push(repair.loop.reason);
  }
  // The install comes first. With nothing after it, passing means nothing.
  if (!isDecided(sync) && checks.length < 2) objections.push("no checks were run");
  return objections;
}
