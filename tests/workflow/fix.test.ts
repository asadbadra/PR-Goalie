import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SonarIssue } from "../../src/tools/sonar.js";
import type { TirionStatus } from "../../src/tools/tirion.js";
import { repairLoop, type RepairOptions } from "../../src/workflow/fix.js";
import type { RanCheck } from "../../src/types.js";
import { repairTask } from "../../src/workflow/repair-task.js";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let checkout: string;
let headSha: string;
let tasks: string[];

const git = (...args: string[]) =>
  execFileSync("/usr/bin/git", args, { cwd: checkout, encoding: "utf8" }).trim();
const read = (name: string) => readFileSync(join(checkout, name), "utf8");
function write(name: string, text: string): void {
  mkdirSync(dirname(join(checkout, name)), { recursive: true });
  writeFileSync(join(checkout, name), text);
}
const lines = (amount: number) => "line\n".repeat(amount);

beforeEach(() => {
  checkout = mkdtempSync(join(tmpdir(), "goalie-fix-"));
  tasks = [];
  // No machine-wide git settings: a night run must not depend on a name and email being set.
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  git("init", "-q", "-b", "nightshift/pr-7");
  write("code.txt", "broken\n");
  write(".gitignore", "ignored/\n");
  write(".github/ci.yml", "ci\n");
  write("tests/a.txt", "one\ntwo\n");
  write("src/b.spec.ts", "one\n");
  git("add", ".");
  git("-c", "user.name=A", "-c", "user.email=a@example.com", "commit", "-qm", "change");
  headSha = git("rev-parse", "HEAD");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(checkout, { recursive: true, force: true });
});

const result = (status: RanCheck["status"], outputTail = ""): RanCheck => ({
  name: "lint",
  command: "npm run lint",
  status,
  durationSec: 1,
  outputTail,
});
const issue: SonarIssue = {
  rule: "typescript:S1",
  severity: "MAJOR",
  file: "src/a.ts",
  line: 12,
  message: "Remove this\nduplicate",
};

type Run = () => TirionStatus | void;

/** A Tirion that does the next of `runs` each time, repeating the last one. */
function fakeTirion(...runs: Run[]): RepairOptions["runTirion"] {
  return async (task, folder) => {
    expect(folder).toBe(checkout);
    const run = runs[Math.min(tasks.length, runs.length - 1)];
    tasks.push(task);
    const status = run?.() ?? "succeeded";
    return { status, summary: `run ${tasks.length}`, exitCode: 0, durationSec: 1, resultFile: "none" };
  };
}

/** Passes once code.txt says so. Like a real build, it leaves a file behind. */
const checkCode = vi.fn<RepairOptions["runChecks"]>(async () => {
  write("build-output.txt", lines(500));
  const code = read("code.txt").trim();
  return [result(code === "fixed" ? "pass" : "fail", `code is ${code}`)];
});

beforeEach(() => void checkCode.mockClear());

const repair = (runTirion: RepairOptions["runTirion"], changes: Partial<RepairOptions> = {}) =>
  repairLoop({
    pr: 7,
    checkout,
    headSha,
    failures: [result("fail", "code is broken")],
    sonarIssues: [],
    protectedPaths: [".github/", "nightshift.yml"],
    author: { name: "Crew", email: "crew@example.com" },
    runChecks: checkCode,
    runTirion,
    ...changes,
  });

const fix = () => write("code.txt", "fixed\n");

function expectClean(): void {
  expect(git("branch", "--show-current")).toBe("nightshift/pr-7");
  expect(git("status", "--porcelain")).toBe("");
}
function expectDiscarded(): void {
  expect(git("rev-parse", "HEAD")).toBe(headSha);
  expectClean();
}

describe("a repair that works", () => {
  it("is committed after the first attempt", async () => {
    const outcome = await repair(fakeTirion(fix));

    expect(outcome).toEqual({
      status: "repaired",
      reason: "all checks pass after 1 attempt",
      attempts: [
        {
          task: tasks[0],
          tirion: { status: "succeeded", summary: "run 1" },
          reconnected: false,
          filesChanged: ["code.txt"],
          checks: [result("pass", "code is fixed")],
        },
      ],
      finalChecks: [result("pass", "code is fixed")],
      stats: {
        filesChanged: ["code.txt"],
        linesAdded: 1,
        linesRemoved: 1,
        testFilesDeleted: [],
        testLinesAdded: 0,
        testLinesRemoved: 0,
        protectedPathsTouched: [],
      },
    });
    expect(git("log", "-1", "--format=%an <%ae> %cn %s %P")).toBe(
      `Crew <crew@example.com> Crew fix: repair pr-7 (attempt 1) ${headSha}`,
    );
    // What the check left behind is neither committed nor kept.
    expect(git("diff", "--name-only", headSha, "HEAD")).toBe("code.txt");
    expectClean();
  });

  it("can take three attempts, each building on the one before with the new failures", async () => {
    const outcome = await repair(
      fakeTirion(
        () => write("new.txt", "kept\n"),
        () => write("code.txt", "better\n"),
        fix,
      ),
    );

    expect(outcome.status).toBe("repaired");
    expect(outcome.attempts.map(({ filesChanged }) => filesChanged)).toEqual([
      ["new.txt"],
      ["code.txt", "new.txt"],
      ["code.txt", "new.txt"],
    ]);
    expect(tasks[2]).toContain("code is better");
    expect(tasks[2]).not.toContain("code is broken");
    expect(git("log", "-1", "--format=%s %P")).toBe(`fix: repair pr-7 (attempt 3) ${headSha}`);
    expect(read("new.txt")).toBe("kept\n");
    expectClean();
  });

  it("counts a lost connection and its retry as one attempt, dropping the unfinished work", async () => {
    const lost = () => {
      write("half-done.txt", "");
      return "connection_lost" as const;
    };
    const outcome = await repair(fakeTirion(lost, fix), { maxAttempts: 1 });

    expect(outcome.status).toBe("repaired");
    expect(outcome.attempts).toMatchObject([{ reconnected: true, filesChanged: ["code.txt"] }]);
    expect(tasks).toHaveLength(2);
  });

  it("becomes the crew's own commit even if Tirion committed on another branch", async () => {
    const commit = () => {
      fix();
      git("checkout", "-q", "-b", "mine");
      git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qam", "mine");
    };
    expect((await repair(fakeTirion(commit))).status).toBe("repaired");
    expect(git("log", "-1", "--format=%an %P")).toBe(`Crew ${headSha}`);
    expectClean();
  });

  it("gives the same commit content when run again after a kill", async () => {
    await repair(fakeTirion(fix));
    const tree = git("rev-parse", "HEAD^{tree}");
    write("left-over.txt", "");
    writeFileSync(join(checkout, ".git", "index.lock"), "");

    expect((await repair(fakeTirion(fix))).status).toBe("repaired");
    expect(git("rev-parse", "HEAD^{tree}", "HEAD^")).toBe(`${tree}\n${headSha}`);
  });
});

describe("giving up", () => {
  it("leaves the working folder clean and says what still fails", async () => {
    const outcome = await repair(fakeTirion(() => write("code.txt", `try ${tasks.length}\n`)));

    expect(outcome).toMatchObject({
      status: "gave-up",
      reason: "gave up after 3 attempts: still failing: lint",
      finalChecks: [{ status: "fail", outputTail: "code is try 3" }],
      stats: { filesChanged: ["code.txt"] },
    });
    expect(outcome.attempts).toHaveLength(3);
    expectDiscarded();
  });

  it.each(["failed", "timed_out"] as const)("counts a run that %s as an attempt", async (status) => {
    const outcome = await repair(fakeTirion(() => status), { maxAttempts: 2 });
    expect(outcome.status).toBe("gave-up");
    expect(outcome.attempts.map(({ tirion }) => tirion.status)).toEqual([status, status]);
  });

  it("retries a lost connection only once per attempt", async () => {
    const outcome = await repair(fakeTirion(() => "connection_lost"), { maxAttempts: 2 });
    expect(outcome.attempts).toHaveLength(2);
    expect(tasks).toHaveLength(4);
  });

  it("does not call checks that pass without a change a repair", async () => {
    const passing = async () => [result("pass")];
    const outcome = await repair(fakeTirion(() => undefined), { runChecks: passing });
    expect(outcome).toMatchObject({
      status: "gave-up",
      reason: "gave up after 1 attempt: the checks pass, but nothing was changed",
    });
    // With a SonarQube issue open there is still something to ask for.
    await repair(fakeTirion(() => undefined), { runChecks: passing, sonarIssues: [issue] });
    expect(tasks).toHaveLength(1 + 3);
    expectDiscarded();
  });

  it("does not take an empty list of checks for success", async () => {
    const outcome = await repair(fakeTirion(fix), { runChecks: async () => [] });
    expect(outcome).toMatchObject({
      status: "gave-up",
      reason: "gave up after 3 attempts: no checks were run",
    });
  });
});

describe("a change that is not allowed", () => {
  it.each<[string, () => void, string]>([
    [
      "deletes a test file",
      () => rmSync(join(checkout, "src/b.spec.ts")),
      "the repair deleted test files: src/b.spec.ts",
    ],
    [
      "removes more test lines than it adds",
      () => write("tests/a.txt", "three\n"),
      "the repair removed 2 lines from test files and added 1",
    ],
    [
      "edits a protected path",
      () => write(".github/ci.yml", "easier\n"),
      "the repair changed protected paths: .github/ci.yml",
    ],
    [
      "adds a protected file",
      () => write("nightshift.yml", "checks: []\n"),
      "the repair changed protected paths: nightshift.yml",
    ],
    [
      "changes too many lines",
      () => write("new.txt", lines(199)),
      "the repair changed 201 lines, over the limit of 200",
    ],
    [
      "hides its size by calling the file binary",
      () => {
        write(".gitattributes", "*.txt binary\n");
        write("new.txt", lines(300));
      },
      "the repair changed 303 lines, over the limit of 200",
    ],
  ])("is discarded before any check when it %s", async (_name, work, reason) => {
    const both = () => {
      fix();
      work();
    };
    const outcome = await repair(fakeTirion(both));
    expect(outcome).toMatchObject({ status: "rejected", reason, finalChecks: [] });
    expect(outcome.attempts).toHaveLength(1);
    expect(checkCode).not.toHaveBeenCalled();
    expectDiscarded();
  });

  it("is measured over all attempts together, up to and including the limit", async () => {
    const grow = () => write(`new-${tasks.length}.txt`, lines(5));
    const outcome = await repair(fakeTirion(grow), { maxLinesChanged: 10 });
    expect(outcome.status).toBe("rejected");
    expect(outcome.attempts).toHaveLength(3);
    expectDiscarded();
  });
});

describe("repairTask", () => {
  it("holds the evidence and the fixed rules", () => {
    const task = repairTask({
      failures: [result("fail", "before\n```\nafter"), { ...result("timeout"), name: "test" }],
      sonarIssues: [issue, { ...issue, line: null }],
      protectedPaths: [".github/", "nightshift.yml"],
    });
    expect(task).toContain('Check "lint" failed.\nCommand: npm run lint\n');
    expect(task).toContain("\n````\nbefore\n```\nafter\n````\n");
    expect(task).toContain('Check "test" ran out of time.');
    expect(task).toContain("- typescript:S1 at src/a.ts:12: Remove this duplicate");
    expect(task).toContain("- typescript:S1 at src/a.ts: Remove this duplicate");
    expect(task).toContain("Do not delete or skip tests.");
    expect(task).toContain(
      "- Do not run npm install or any command that needs the network, and do not run browser tests: the crew runs the checks afterwards.",
    );
    expect(task).toContain("protected paths: .github/, nightshift.yml");
    expect(task.endsWith("- Do not commit.\n- Do not push.")).toBe(true);
  });

  it("leaves out what there is none of", () => {
    const task = repairTask({ failures: [], sonarIssues: [], protectedPaths: [] });
    expect(task).not.toContain("SonarQube issues");
    expect(task).not.toContain("protected paths");
  });
});
