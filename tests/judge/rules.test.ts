import { describe, expect, it } from "vitest";
import { judge, type Evidence, type RepairEvidence } from "../../src/judge/rules.js";
import type { CheckResult } from "../../src/types.js";

function results(statuses: Record<string, CheckResult["status"]>): CheckResult[] {
  return Object.entries(statuses).map(([name, status]) => ({
    name,
    status,
    durationSec: 1,
    outputTail: "",
  }));
}

const passing = results({ lint: "pass", test: "pass" });

/** Evidence for a pull request with nothing wrong, plus the given changes. */
function evidence(changes: Partial<Evidence> = {}): Evidence {
  return {
    baseline: passing,
    checks: passing,
    sync: "up-to-date",
    gate: { status: "passed", failedConditions: [] },
    prAgeDays: 3,
    emptyAgainstMain: false,
    ...changes,
  };
}

/** A small repair with nothing wrong, plus the given changes. */
function repair(changes: Partial<RepairEvidence> = {}): RepairEvidence {
  return {
    attempts: 1,
    filesChanged: 2,
    linesChanged: 14,
    testFilesDeleted: [],
    testLinesAdded: 0,
    testLinesRemoved: 0,
    protectedPathsTouched: [],
    gaveUp: false,
    ...changes,
  };
}

const failedGate: Evidence["gate"] = {
  status: "failed",
  failedConditions: [
    { metric: "new_coverage", actual: "42", threshold: "80" },
    { metric: "new_bugs", actual: "2", threshold: "0" },
  ],
};

describe("each rule", () => {
  it.each<[string, Partial<Evidence>, string, string]>([
    [
      "1: nothing left against main",
      { emptyAgainstMain: true },
      "outdated",
      "no changes are left once main is merged in",
    ],
    [
      "2: unresolved conflicts",
      { sync: "unresolved" },
      "needs-human",
      "conflicts with main are unresolved",
    ],
    [
      "3: protected path touched",
      { repair: repair({ protectedPathsTouched: [".github/", "nightshift.yml"] }) },
      "needs-human",
      "the repair touched protected paths: .github/, nightshift.yml",
    ],
    [
      "4: test file deleted",
      { repair: repair({ testFilesDeleted: ["a.test.ts"], testLinesAdded: 9 }) },
      "needs-human",
      "the repair deleted test files (a.test.ts), and the crew will not weaken tests",
    ],
    [
      "4: more test lines removed than added",
      { repair: repair({ testLinesAdded: 2, testLinesRemoved: 3 }) },
      "needs-human",
      "the repair removed 3 lines from test files and added 2, and the crew will not weaken tests",
    ],
    [
      "5: one line over the default limit",
      { repair: repair({ linesChanged: 201 }) },
      "needs-human",
      "the repair changed 201 lines, over the limit of 200",
    ],
    [
      "5: over a limit that was set",
      { repair: repair({ linesChanged: 11 }), limits: { maxRepairLines: 10 } },
      "needs-human",
      "the repair changed 11 lines, over the limit of 10",
    ],
    [
      "6: repair gave up",
      {
        repair: repair({ attempts: 3, gaveUp: true }),
        checks: results({ lint: "fail", test: "timeout" }),
        gate: failedGate,
      },
      "needs-human",
      "the repair gave up after 3 attempts, still failing: lint, test, SonarQube gate",
    ],
    [
      "7: failing here and passing on main",
      { checks: results({ lint: "pass", test: "fail" }) },
      "needs-human",
      "failing on the pull request but not on main: test",
    ],
    [
      "7: timing out here and passing on main",
      { checks: results({ lint: "pass", test: "timeout" }) },
      "needs-human",
      "failing on the pull request but not on main: test",
    ],
    [
      "8: gate failed",
      { gate: failedGate },
      "needs-human",
      "the SonarQube gate failed: new_coverage is 42 (threshold 80), new_bugs is 2 (threshold 0)",
    ],
    [
      "8: gate timed out",
      { gate: { status: "timeout", failedConditions: [] } },
      "needs-human",
      "the SonarQube result never arrived",
    ],
    [
      "9: repaired",
      { repair: repair() },
      "repaired",
      "nothing blocks it after the crew's repair",
    ],
    [
      "9: conflicts resolved",
      { sync: "resolved" },
      "repaired",
      "nothing blocks it after the crew's repair",
    ],
    ["10: ready", {}, "ready", "nothing blocks it, and the crew changed no code"],
  ])("%s", (_name, changes, verdict, reason) => {
    expect(judge(evidence(changes))).toMatchObject({ verdict, reason });
  });
});

describe("borders between rules", () => {
  it.each<[string, Partial<Evidence>, string, string]>([
    [
      "1 before 2",
      { emptyAgainstMain: true, sync: "unresolved" },
      "outdated",
      "no changes are left",
    ],
    [
      "3 before 5",
      { repair: repair({ protectedPathsTouched: [".github/"], linesChanged: 900 }) },
      "needs-human",
      "protected paths",
    ],
    [
      "7 before 8",
      { checks: results({ test: "fail" }), gate: failedGate },
      "needs-human",
      "failing on the pull request",
    ],
  ])("applies the earlier rule when two match: %s", (_name, changes, verdict, reason) => {
    const judgement = judge(evidence(changes));
    expect(judgement.verdict).toBe(verdict);
    expect(judgement.reason).toContain(reason);
  });

  it("allows a repair exactly at the size limit", () => {
    expect(judge(evidence({ repair: repair({ linesChanged: 200 }) })).verdict).toBe("repaired");
  });

  it("allows a repair that replaces as many test lines as it removes", () => {
    const balanced = repair({ testLinesAdded: 3, testLinesRemoved: 3 });
    expect(judge(evidence({ repair: balanced })).verdict).toBe("repaired");
  });

  it("is ready when there is no gate", () => {
    const gate: Evidence["gate"] = { status: "none", failedConditions: [] };
    expect(judge(evidence({ gate })).verdict).toBe("ready");
  });
});

describe("failures on main", () => {
  it("does not hold a failure shared with main against the pull request", () => {
    const judgement = judge(
      evidence({
        baseline: results({ lint: "pass", test: "fail" }),
        checks: results({ lint: "pass", test: "timeout" }),
      }),
    );
    expect(judgement).toEqual({
      verdict: "ready",
      reason: "nothing blocks it, and the crew changed no code; also failing on main: test",
      facts: ["also failing on main: test"],
    });
  });

  it("names the pull request's own failures apart from the shared ones", () => {
    const { verdict, reason } = judge(
      evidence({
        baseline: results({ lint: "pass", test: "fail" }),
        checks: results({ lint: "fail", test: "fail" }),
      }),
    );
    expect(verdict).toBe("needs-human");
    expect(reason).toBe(
      "failing on the pull request but not on main: lint; also failing on main: test",
    );
  });

  it("holds a failing check that main never ran against the pull request", () => {
    const checks = results({ lint: "pass", test: "pass", e2e: "fail" });
    expect(judge(evidence({ checks })).verdict).toBe("needs-human");
  });
});

describe("a skipped gate", () => {
  const skipped: Evidence["gate"] = { status: "skipped", failedConditions: [] };

  it("blocks nothing, but a good verdict says the gate had no part in it", () => {
    const ready = judge(evidence({ gate: skipped }));
    expect(ready.verdict).toBe("ready");
    expect(ready.reason).toBe("nothing blocks it, and the crew changed no code; the SonarQube gate was skipped: SONAR_PROJECT_KEY is not set");
    expect(ready.facts).toContain("SonarQube gate skipped: no project set");
    expect(judge(evidence({ gate: skipped, repair: repair() })).reason).toContain("gate was skipped");
  });

  it("leaves the reason of a pull request that needs a person as it was", () => {
    const human = judge(evidence({ gate: skipped, checks: results({ lint: "fail", test: "pass" }) }));
    expect(human).toMatchObject({ verdict: "needs-human", reason: "failing on the pull request but not on main: lint" });
  });
});

describe("facts", () => {
  it("describes a repair", () => {
    expect(judge(evidence({ sync: "resolved", repair: repair() })).facts).toEqual([
      "conflicts with main resolved",
      "repair changed 2 files and 14 lines in 1 attempt",
    ]);
  });

  it("describes what is wrong", () => {
    const checks = results({ lint: "fail", test: "pass" });
    expect(judge(evidence({ sync: "unresolved", checks, gate: failedGate })).facts).toEqual([
      "conflicts with main unresolved",
      "failing: lint",
      "SonarQube gate failed: new_coverage is 42 (threshold 80), new_bugs is 2 (threshold 0)",
    ]);
  });

  it("says how long an outdated pull request has been open", () => {
    const gate: Evidence["gate"] = { status: "timeout", failedConditions: [] };
    const outdated = evidence({ emptyAgainstMain: true, prAgeDays: 412, sync: "merged", gate });
    expect(judge(outdated).facts).toEqual([
      "open for 412 days",
      "main merged in",
      "no SonarQube result in time",
    ]);
  });

  it("does not invent a failure when a repair gave up with nothing failing", () => {
    const { reason } = judge(evidence({ repair: repair({ gaveUp: true }) }));
    expect(reason).toBe(
      "the repair gave up after 1 attempt, still failing: nothing in the final evidence",
    );
  });
});
