import type { CheckResult, PrResult } from "../types.js";

export interface RepairEvidence {
  attempts: number;
  filesChanged: number;
  linesChanged: number;
  testFilesDeleted: string[];
  testLinesAdded: number;
  testLinesRemoved: number;
  protectedPathsTouched: string[];
  /** The repair loop ran out of attempts with something still failing. */
  gaveUp: boolean;
}

export interface GateEvidence {
  /** `skipped`: no SonarQube project was set, so the gate was never asked. */
  status: "passed" | "failed" | "none" | "timeout" | "skipped";
  failedConditions: { metric: string; actual: string; threshold: string }[];
}

export interface Evidence {
  /**
   * The check results on main. Include the install step here and in `checks`: when an install fails
   * no check runs, and an empty list alone cannot show that.
   */
  baseline: CheckResult[];
  /** The final check results on the pull request. */
  checks: CheckResult[];
  sync: "up-to-date" | "merged" | "resolved" | "unresolved";
  gate: GateEvidence;
  /** Absent when the crew changed nothing. */
  repair?: RepairEvidence;
  limits?: { maxRepairLines: number };
  prAgeDays: number;
  /** The pull request has no changes left once main is merged in. */
  emptyAgainstMain: boolean;
}

export interface Judgement {
  verdict: PrResult["verdict"];
  reason: string;
  /** Short plain statements for the report. */
  facts: string[];
}

type Decision = Pick<Judgement, "verdict" | "reason">;
type Rule = (evidence: Evidence) => Decision | undefined;

const DEFAULT_MAX_REPAIR_LINES = 200;

export const GATE_SKIPPED = "the SonarQube gate was skipped: SONAR_PROJECT_KEY is not set";

// The first rule that gives a decision wins.
const RULES: Rule[] = [
  ({ emptyAgainstMain }) =>
    emptyAgainstMain
      ? { verdict: "outdated", reason: "no changes are left once main is merged in" }
      : undefined,

  ({ sync }) => (sync === "unresolved" ? needsHuman("conflicts with main are unresolved") : undefined),

  ({ repair }) =>
    repair && repair.protectedPathsTouched.length > 0
      ? needsHuman(`the repair touched protected paths: ${repair.protectedPathsTouched.join(", ")}`)
      : undefined,

  ({ repair }) => (repair ? judgeTestChanges(repair) : undefined),

  ({ repair, limits }) => {
    const limit = limits?.maxRepairLines ?? DEFAULT_MAX_REPAIR_LINES;
    return repair && repair.linesChanged > limit
      ? needsHuman(`the repair changed ${repair.linesChanged} lines, over the limit of ${limit}`)
      : undefined;
  },

  (evidence) =>
    evidence.repair?.gaveUp
      ? needsHuman(
          `the repair gave up after ${count(evidence.repair.attempts, "attempt")}, still failing: ${stillFailing(evidence)}`,
        )
      : undefined,

  (evidence) => {
    const { own } = splitFailures(evidence);
    return own.length > 0
      ? needsHuman(`failing on the pull request but not on main: ${own.join(", ")}`)
      : undefined;
  },

  ({ gate }) => judgeGate(gate),

  ({ repair, sync }) =>
    repair || sync === "resolved"
      ? { verdict: "repaired", reason: "nothing blocks it after the crew's repair" }
      : undefined,
];

/** Decides the verdict on one pull request from its evidence alone. */
export function judge(evidence: Evidence): Judgement {
  const decision = firstDecision(evidence);
  const { shared } = splitFailures(evidence);
  const alsoOnMain = shared.length > 0 ? [`also failing on main: ${shared.join(", ")}`] : [];
  // A good verdict says that the gate had no part in it.
  const isGood = decision.verdict === "ready" || decision.verdict === "repaired";
  const skipped = isGood && evidence.gate.status === "skipped" ? [GATE_SKIPPED] : [];
  return {
    verdict: decision.verdict,
    reason: [decision.reason, ...skipped, ...alsoOnMain].join("; "),
    facts: [...collectFacts(evidence), ...alsoOnMain],
  };
}

function firstDecision(evidence: Evidence): Decision {
  for (const rule of RULES) {
    const decision = rule(evidence);
    if (decision !== undefined) return decision;
  }
  return { verdict: "ready", reason: "nothing blocks it, and the crew changed no code" };
}

function needsHuman(reason: string): Decision {
  return { verdict: "needs-human", reason };
}

function judgeTestChanges(repair: RepairEvidence): Decision | undefined {
  const { testFilesDeleted, testLinesAdded, testLinesRemoved } = repair;
  if (testFilesDeleted.length > 0) {
    return needsHuman(
      `the repair deleted test files (${testFilesDeleted.join(", ")}), and the crew will not weaken tests`,
    );
  }
  if (testLinesRemoved > testLinesAdded) {
    return needsHuman(
      `the repair removed ${testLinesRemoved} lines from test files and added ${testLinesAdded}, and the crew will not weaken tests`,
    );
  }
  return undefined;
}

function judgeGate(gate: GateEvidence): Decision | undefined {
  if (gate.status === "failed") {
    return needsHuman(`the SonarQube gate failed: ${describeConditions(gate)}`);
  }
  if (gate.status === "timeout") return needsHuman("the SonarQube result never arrived");
  return undefined;
}

function describeConditions({ failedConditions }: GateEvidence): string {
  return failedConditions
    .map(({ metric, actual, threshold }) => `${metric} is ${actual} (threshold ${threshold})`)
    .join(", ");
}

/**
 * The failing checks, by whether main fails them too. A check that main never ran counts as the pull
 * request's own: nothing shows that main is to blame.
 */
function splitFailures({ baseline, checks }: Evidence): { own: string[]; shared: string[] } {
  const failing = (results: CheckResult[]) =>
    results.filter(({ status }) => status !== "pass").map(({ name }) => name);
  const onMain = new Set(failing(baseline));
  const onPr = failing(checks);
  return {
    own: onPr.filter((name) => !onMain.has(name)),
    shared: onPr.filter((name) => onMain.has(name)),
  };
}

function stillFailing(evidence: Evidence): string {
  const names = splitFailures(evidence).own;
  if (evidence.gate.status === "failed") names.push("SonarQube gate");
  return names.length > 0 ? names.join(", ") : "nothing in the final evidence";
}

function collectFacts(evidence: Evidence): string[] {
  const { sync, repair, gate, emptyAgainstMain, prAgeDays } = evidence;
  const { own } = splitFailures(evidence);
  const facts: string[] = [];
  if (emptyAgainstMain) facts.push(`open for ${count(prAgeDays, "day")}`);
  if (sync === "merged") facts.push("main merged in");
  if (sync === "resolved") facts.push("conflicts with main resolved");
  if (sync === "unresolved") facts.push("conflicts with main unresolved");
  if (repair) {
    const size = `${count(repair.filesChanged, "file")} and ${count(repair.linesChanged, "line")}`;
    facts.push(`repair changed ${size} in ${count(repair.attempts, "attempt")}`);
  }
  if (own.length > 0) facts.push(`failing: ${own.join(", ")}`);
  if (gate.status === "failed") facts.push(`SonarQube gate failed: ${describeConditions(gate)}`);
  if (gate.status === "timeout") facts.push("no SonarQube result in time");
  if (gate.status === "skipped") facts.push("SonarQube gate skipped: no project set");
  return facts;
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}
