import { git, gitFiles, snapshot } from "../tools/git.js";
import type { SonarIssue } from "../tools/sonar.js";
import type { TirionResult, TirionStatus } from "../tools/tirion.js";
import type { RanCheck } from "../types.js";
import { repairTask } from "./repair-task.js";
import { removeLocks, startBranch } from "./sync.js";

export interface RepairOptions {
  pr: number;
  /** The crew's own clone. Anything uncommitted in it is thrown away. */
  checkout: string;
  /** The commit that `failures` and `sonarIssues` are about. Every run starts from it. */
  headSha: string;
  failures: RanCheck[];
  sonarIssues: SonarIssue[];
  /** Files, and folders with everything in them, from the repository's root. */
  protectedPaths: string[];
  /** Who the repair commit is by. */
  author: { name: string; email: string };
  /** Runs every check, the install included: an install that fails is a failure too. */
  runChecks: (checkout: string) => Promise<RanCheck[]>;
  runTirion: (task: string, checkout: string) => Promise<TirionResult>;
  /** Hints for Tirion, put above every task. The task's own rules stay last. */
  preface?: string;
  maxAttempts?: number;
  /** Lines added plus lines removed. */
  maxLinesChanged?: number;
}

/** The whole repair so far, compared with `headSha`. */
export interface RepairStats {
  filesChanged: string[];
  linesAdded: number;
  linesRemoved: number;
  testFilesDeleted: string[];
  testLinesAdded: number;
  testLinesRemoved: number;
  protectedPathsTouched: string[];
}

export interface RepairAttempt {
  task: string;
  tirion: { status: TirionStatus; summary: string };
  /** Tirion lost its connection once and was started again. */
  reconnected: boolean;
  /** Every file that differs from `headSha` after this attempt. */
  filesChanged: string[];
  /** Empty when the change was rejected before any check ran. */
  checks: RanCheck[];
}

export interface RepairResult {
  /** Only `repaired` leaves a commit. Otherwise the branch is back at `headSha`. */
  status: "repaired" | "gave-up" | "rejected";
  reason: string;
  attempts: RepairAttempt[];
  /** The last check results. Unless repaired, they are about a change that was then discarded. */
  finalChecks: RanCheck[];
  /** The last change, also when it was then discarded. */
  stats: RepairStats;
}

interface FileChange {
  name: string;
  added: number;
  removed: number;
}

const TEST_FOLDER = /(?:^|\/)(?:tests?|__tests__)\//;
const TEST_NAME = /\.(?:test|spec)\.[^/]+$/;
const isTestFile = (path: string) => TEST_FOLDER.test(path) || TEST_NAME.test(path);

/**
 * Has Tirion repair the crew's branch of a PR, checking its work after every attempt. It starts over
 * from `headSha` every time, so it can be repeated after a kill. Throws only when git itself fails.
 */
export async function repairLoop(options: RepairOptions): Promise<RepairResult> {
  const { pr, checkout, headSha, sonarIssues, protectedPaths } = options;
  const { maxAttempts = 3, maxLinesChanged = 200, preface = "" } = options;
  const branch = `nightshift/pr-${pr}`;

  await removeLocks(checkout);
  await startBranch(checkout, branch, headSha);

  let tree = await git(checkout, ["rev-parse", `${headSha}^{tree}`]);
  let stats = await measure(checkout, headSha, tree, protectedPaths);
  let failures = options.failures;
  let finalChecks: RanCheck[] = [];
  const attempts: RepairAttempt[] = [];

  /** Puts exactly the repair so far in the working folder, without what a run or a check left there. */
  const showRepair = async () => {
    await startBranch(checkout, branch, headSha);
    await git(checkout, ["read-tree", "--reset", "-u", tree]);
  };
  const finish = async (
    status: RepairResult["status"],
    reason: string,
    commit = headSha,
  ): Promise<RepairResult> => {
    await startBranch(checkout, branch, commit);
    return { status, reason, attempts, finalChecks, stats };
  };

  while (attempts.length < maxAttempts) {
    const rules = repairTask({ failures, sonarIssues, protectedPaths });
    const task = preface === "" ? rules : `${preface}\n\n${rules}`;
    let tirion = await options.runTirion(task, checkout);
    const reconnected = tirion.status === "connection_lost";
    if (reconnected) {
      await showRepair();
      tirion = await options.runTirion(task, checkout);
    }

    // The files themselves are compared, so it makes no difference if Tirion committed after all.
    tree = await snapshot(checkout);
    stats = await measure(checkout, headSha, tree, protectedPaths);
    const attempt: RepairAttempt = {
      task,
      tirion: { status: tirion.status, summary: tirion.summary },
      reconnected,
      filesChanged: stats.filesChanged,
      checks: [],
    };
    attempts.push(attempt);
    const objection = findObjection(stats, maxLinesChanged);
    if (objection !== undefined) return finish("rejected", objection);

    await showRepair();
    finalChecks = await options.runChecks(checkout);
    attempt.checks = finalChecks;
    failures = finalChecks.filter(({ status }) => status !== "pass");
    // No checks is no evidence, so it never counts as everything passing.
    if (finalChecks.length > 0 && failures.length === 0) {
      if (stats.filesChanged.length > 0) {
        const commit = await commitTree(options, tree, attempts.length);
        return finish("repaired", `all checks pass after ${count(attempts.length, "attempt")}`, commit);
      }
      // Green without a change is not a repair, and there is nothing left to ask for.
      if (sonarIssues.length === 0) break;
    }
    await showRepair();
  }
  return finish("gave-up", describeGivingUp(attempts.length, finalChecks, stats));
}

/** Commits the tree that was measured and checked, whatever the checks did to the files since. */
function commitTree(options: RepairOptions, tree: string, attempt: number): Promise<string> {
  const { checkout, headSha, author, pr } = options;
  const message = `fix: repair pr-${pr} (attempt ${attempt})`;
  return git(checkout, ["commit-tree", tree, "-p", headSha, "-m", message], {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  });
}

async function measure(
  checkout: string,
  from: string,
  to: string,
  protectedPaths: readonly string[],
): Promise<RepairStats> {
  const diff = ["diff-tree", "-r", "-z", "--no-renames"];
  const entries = await gitFiles(checkout, [...diff, "--numstat", from, to]);
  const deleted = await gitFiles(checkout, [
    ...diff, "--name-only", "--diff-filter=D", from, to,
  ]);
  const files: FileChange[] = [];
  for (const entry of entries) {
    const [added, removed, ...rest] = entry.split("\t");
    const name = rest.join("\t");
    files.push(
      added === "-"
        ? await countBinary(checkout, from, to, name)
        : { name, added: Number(added), removed: Number(removed) },
    );
  }
  const names = files.map(({ name }) => name);
  const tests = files.filter(({ name }) => isTestFile(name));
  return {
    filesChanged: names,
    linesAdded: sum(files.map(({ added }) => added)),
    linesRemoved: sum(files.map(({ removed }) => removed)),
    testFilesDeleted: deleted.filter(isTestFile),
    testLinesAdded: sum(tests.map(({ added }) => added)),
    testLinesRemoved: sum(tests.map(({ removed }) => removed)),
    protectedPathsTouched: names.filter((name) =>
      protectedPaths.some((path) => isWithin(name, path)),
    ),
  };
}

/**
 * Counts the lines of a file git calls binary, for which it gives no numbers. A repair can cause that
 * with one .gitattributes line, so it must not hide the size of a change.
 */
async function countBinary(
  checkout: string,
  from: string,
  to: string,
  name: string,
): Promise<FileChange> {
  const patch = await git(checkout, [
    "diff-tree", "-r", "-p", "--text", "--no-renames", "--no-ext-diff", "--no-textconv",
    from, to, "--", `:(literal)${name}`,
  ]);
  const lines = patch.split("\n");
  const start = lines.findIndex((line) => line.startsWith("@@"));
  const body = start === -1 ? [] : lines.slice(start);
  return {
    name,
    added: body.filter((line) => line.startsWith("+")).length,
    removed: body.filter((line) => line.startsWith("-")).length,
  };
}

function isWithin(file: string, path: string): boolean {
  const plain = path.replace(/^\.?\//, "").replace(/\/$/, "");
  return file === plain || file.startsWith(`${plain}/`);
}

function findObjection(stats: RepairStats, maxLinesChanged: number): string | undefined {
  const { protectedPathsTouched, testFilesDeleted, testLinesAdded, testLinesRemoved } = stats;
  if (protectedPathsTouched.length > 0) {
    return `the repair changed protected paths: ${protectedPathsTouched.join(", ")}`;
  }
  if (testFilesDeleted.length > 0) {
    return `the repair deleted test files: ${testFilesDeleted.join(", ")}`;
  }
  if (testLinesRemoved > testLinesAdded) {
    return `the repair removed ${testLinesRemoved} lines from test files and added ${testLinesAdded}`;
  }
  const lines = stats.linesAdded + stats.linesRemoved;
  return lines > maxLinesChanged
    ? `the repair changed ${lines} lines, over the limit of ${maxLinesChanged}`
    : undefined;
}

function describeGivingUp(attempts: number, checks: RanCheck[], stats: RepairStats): string {
  const failing = checks.filter(({ status }) => status !== "pass").map(({ name }) => name);
  let problem = `still failing: ${failing.join(", ")}`;
  if (checks.length === 0) problem = "no checks were run";
  else if (failing.length === 0 && stats.filesChanged.length === 0) {
    problem = "the checks pass, but nothing was changed";
  }
  return `gave up after ${count(attempts, "attempt")}: ${problem}`;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}
