import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { receiptOf } from "../../src/dashboard/snapshot.js";
import { createRedactor } from "../../src/tools/redact.js";
import type { RanCheck } from "../../src/types.js";
import type { Decision } from "../../src/workflow/decide.js";
import { buildReceipt, type Receipt, receiptMarkdown, receiptSection, saveReceipt } from "../../src/workflow/receipt.js";
import type { PrRecord } from "../../src/workflow/steps.js";
import { makeRepo } from "../scout/fixture.js";

const HEAD = "a".repeat(40);
const SYNCED = "b".repeat(40);
const FIXED = "c".repeat(40);

const ran = (name: string, status: RanCheck["status"], outputTail = "ok"): RanCheck => ({
  name, command: `npm run ${name}`, status, exitCode: status === "pass" ? 0 : 1, durationSec: 2.4, outputTail,
});

const record: PrRecord = {
  pr: { pr: 7, headSha: HEAD, mainSha: "m" },
  startedAt: "2026-12-21T21:00:00.000Z",
  sync: { status: "merged", branch: "nightshift/pr-7", sha: SYNCED, emptyAgainstMain: false },
  check: [
    ran("install", "pass"),
    ran("lint", "fail", Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n")),
    { ...ran("test", "pass"), flaky: { failed: 1, runs: 3 } },
  ],
  publish: { sha: SYNCED, repairPr: 31 },
  sonar: { gate: { status: "passed", failedConditions: [] }, issues: [] },
  repair: {
    diagnosis: { cause: "pr-bug", summary: "Unused.", repairable: true, advice: "", evidence: ["read a.ts 1-3"], usedModel: true },
    handoffs: [],
    lessonsUsed: 1,
    loop: {
      status: "repaired", reason: "all checks pass after 1 attempt", attempts: 1, tried: "Done.",
      finalChecks: [ran("install", "pass"), { ...ran("lint", "pass"), exitCode: undefined }],
      stats: { filesChanged: ["a.ts"], linesAdded: 1, linesRemoved: 2, testFilesDeleted: [], testLinesAdded: 0, testLinesRemoved: 0, protectedPathsTouched: [] },
    },
    commit: FIXED,
    review: { approve: true, concerns: [], explanation: "The variable was removed.", usedModel: true },
    guard: [{ rule: "a test file was deleted", passed: true, detail: null }],
  },
  republish: { sha: FIXED, repairPr: 31 },
  resonar: { gate: { status: "passed", failedConditions: [] }, issues: [] },
};
const decision: Decision = {
  verdict: "repaired", reason: "nothing blocks it after the crew's repair", facts: [],
  checks: record.repair!.loop!.finalChecks, gate: { status: "passed", failedConditions: [] },
};

describe("buildReceipt", () => {
  it("holds the commits, checks, gate, diagnosis, repair, Guard, Reviewer and times", () => {
    const receipt = buildReceipt(record, decision, "2026-12-21T21:05:00.000Z");
    expect(receipt).toMatchObject({
      pr: 7, verdict: "repaired", finishedAt: "2026-12-21T21:05:00.000Z",
      commits: { head: HEAD, synced: SYNCED, repaired: FIXED },
      flaky: ["test: failed 1 of 3 runs"],
      sonar: { status: "passed", analysedCommit: FIXED },
      diagnosis: { cause: "pr-bug", evidence: ["read a.ts 1-3"] },
      repair: { status: "repaired", files: 1, linesAdded: 1, linesRemoved: 2 },
      review: { approve: true, reason: "The variable was removed." },
      lessonsUsed: 1,
    });
    expect(receipt.checks[1]).toEqual({ name: "lint", command: "npm run lint", status: "pass", exitCode: null, durationSec: 2.4, outputTail: "ok" });
  });

  it("keeps the last 20 lines of output, and no repaired commit for a refused repair", () => {
    const refused = { ...record, repair: { ...record.repair!, refusedBy: "the Guard's rule refused the repair: x" } };
    const failed = { ...decision, verdict: "needs-human" as const, checks: record.check, gate: { status: "timeout" as const, failedConditions: [] } };
    const receipt = buildReceipt(refused, failed, "t");
    expect(receipt.commits.repaired).toBeNull();
    expect(receipt.sonar).toEqual({ status: "not analysed", analysedCommit: SYNCED });
    expect(receipt.repair?.status).toBe("refused by the Guard");
    expect(receipt.checks[1]?.outputTail.split("\n")).toHaveLength(20);
    expect(receipt.checks[1]?.outputTail.startsWith("line 10")).toBe(true);
  });

  it("is small for a pull request that needed nothing", () => {
    const plain = { ...record, check: record.check.slice(0, 2), repair: null, republish: null, resonar: null };
    const receipt = buildReceipt(plain, { ...decision, checks: record.check }, "t");
    expect(receipt).toMatchObject({ diagnosis: null, repair: null, review: null, guard: [], flaky: [], lessonsUsed: 0 });
    expect(receiptMarkdown(receipt)).not.toContain("Repair:");
  });
});

describe("the forms of a receipt", () => {
  const receipt = buildReceipt(record, decision, "2026-12-21T21:05:00.000Z");

  it("reads as Markdown, and as a collapsed section of the comment", () => {
    const markdown = receiptMarkdown(receipt);
    expect(markdown).toContain(`- Commits: head ${HEAD.slice(0, 12)}, synced ${SYNCED.slice(0, 12)}, repaired ${FIXED.slice(0, 12)}`);
    expect(markdown).toContain("### lint: pass (exit none, 2 s)");
    expect(markdown).toContain("- Guard: every rule passed");
    expect(markdown).toContain("- Flaky: test: failed 1 of 3 runs");
    expect(receiptSection(receipt)).toBe([
      "<details><summary>Receipt</summary>", "",
      `- Commits: head ${HEAD.slice(0, 12)}, synced ${SYNCED.slice(0, 12)}, repaired ${FIXED.slice(0, 12)}`,
      "- Checks: install pass (exit 0), lint pass (exit none)",
      "- Flaky: test: failed 1 of 3 runs",
      `- SonarQube: passed on ${FIXED.slice(0, 12)}`, "", "</details>",
    ].join("\n"));
    const refused = { ...receipt, guard: [{ rule: "r", passed: false, detail: "x" }], review: { approve: false, reason: "no" } };
    expect(receiptMarkdown(refused)).toContain("- Guard: refused: r");
    expect(receiptMarkdown(refused)).toContain("- Reviewer: did not approve: no");
  });

  it("is saved as JSON and Markdown, redacted", async () => {
    const dir = await makeRepo();
    const secret = { ...receipt, reason: "token hunter2-hunter2" };
    await saveReceipt(dir, secret, createRedactor({ MY_TOKEN: "hunter2-hunter2" }));
    const json = await readFile(join(dir, "receipts", "pr-7.json"), "utf8");
    expect(JSON.parse(json)).toMatchObject({ pr: 7, reason: "token ***" });
    expect(await readFile(join(dir, "receipts", "pr-7.md"), "utf8")).toContain("token ***");
  });

  it("gives the page its rows, also for an old receipt with fields missing", () => {
    expect(receiptOf(receipt)?.rows.map(([name]) => name)).toEqual([
      "Commits", "Checks", "Flaky", "SonarQube", "Nurse", "Builder", "Guard's rules", "Guard's Reviewer", "Lessons used", "Time",
    ]);
    expect(receiptOf({ ...receipt, review: { approve: false, reason: "no" }, guard: [{ rule: "r", passed: false, detail: null }] })?.rows)
      .toContainEqual(["Guard's rules", "refused: r"]);
    const old = { pr: 3, startedAt: "a", finishedAt: "b" } as unknown as Receipt;
    expect(receiptOf(old)?.rows).toEqual([
      ["Commits", "head none, synced none, repaired none"], ["Checks", "none run"], ["Lessons used", "0"], ["Time", "a to b"],
    ]);
    expect(receiptOf(undefined)).toBeNull();
  });
});
