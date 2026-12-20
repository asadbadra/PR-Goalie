import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TirionResult, TirionStatus } from "../../src/tools/tirion.js";
import { syncPr, type SyncOptions } from "../../src/workflow/sync.js";

// Each test runs dozens of git commands, which are slow to start on Windows.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let dir: string;
let origin: string;
let workdir: string;
let headSha: string;
let tasks: string[];
let commits = 0;

function git(cwd: string, ...args: string[]): string {
  const identity = ["-c", "user.name=Author", "-c", "user.email=author@example.com"];
  return execFileSync("git", [...identity, ...args], { cwd, encoding: "utf8" }).trim();
}

function commitFile(name: string, text: string): string {
  writeFileSync(join(origin, name), text);
  git(origin, "add", "--all");
  // Numbered, or the same change made on two branches within a second would be one and the same commit.
  commits += 1;
  git(origin, "commit", "-q", "-m", `change ${commits}`);
  return git(origin, "rev-parse", "HEAD");
}

/** Adds commits to main after the PR branched off. */
function moveMain(name: string, text: string): void {
  git(origin, "checkout", "-q", "main");
  commitFile(name, text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "goalie-sync-"));
  origin = join(dir, "origin");
  workdir = join(dir, "work", "clone");
  tasks = [];
  mkdirSync(origin);
  // No machine-wide git settings: a night run must not depend on someone having set a name and email.
  writeFileSync(join(dir, "empty-gitconfig"), "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "empty-gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "core.autocrlf", "false");
  commitFile("shared.txt", "base\n");
  commitFile("other.txt", "other\n");
  git(origin, "checkout", "-q", "-b", "pr/7");
  headSha = commitFile("shared.txt", "from the pr\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const read = (name: string) => readFileSync(join(workdir, name), "utf8").replaceAll("\r\n", "\n");
const write = (name: string, text: string) => writeFileSync(join(workdir, name), text);

/** A Tirion that runs `work` in the checkout and then reports `status`. */
function fakeTirion(work: () => void, status: TirionStatus = "succeeded"): SyncOptions["runTirion"] {
  return (task, checkout) => {
    expect(checkout).toBe(workdir);
    tasks.push(task);
    work();
    const result: TirionResult = {
      status,
      summary: "fake",
      exitCode: status === "succeeded" ? 0 : 1,
      durationSec: 1,
      resultFile: "none",
    };
    return Promise.resolve(result);
  };
}

const mustNotRun: SyncOptions["runTirion"] = () => Promise.reject(new Error("Tirion was called"));
const resolveBoth = fakeTirion(() => write("shared.txt", "from both\n"));

const sync = (runTirion: SyncOptions["runTirion"], changes: Partial<SyncOptions> = {}) =>
  syncPr({
    repoUrl: origin,
    workdir,
    pr: 7,
    headSha,
    mainBranch: "main",
    author: { name: "Crew", email: "crew@example.com" },
    runTirion,
    ...changes,
  });

/** The clone is on the crew's branch with nothing uncommitted and no merge under way. */
function expectTidy(): void {
  expect(git(workdir, "branch", "--show-current")).toBe("nightshift/pr-7");
  expect(git(workdir, "status", "--porcelain")).toBe("");
  expect(existsSync(join(workdir, ".git", "MERGE_HEAD"))).toBe(false);
}

const parents = () => git(workdir, "log", "-1", "--format=%P").split(" ");

describe("without conflicts", () => {
  it("leaves a PR that already has main as it is", async () => {
    const result = await sync(mustNotRun);

    expect(result).toEqual({
      status: "up-to-date",
      branch: "nightshift/pr-7",
      conflictedFiles: [],
      emptyAgainstMain: false,
    });
    expect(git(workdir, "rev-parse", "HEAD")).toBe(headSha);
    expectTidy();
  });

  it("commits a clean merge, and leaves the author's branch alone", async () => {
    moveMain("new.txt", "new\n");

    const result = await sync(mustNotRun);

    expect(result).toMatchObject({ status: "merged", emptyAgainstMain: false });
    expect(read("new.txt")).toBe("new\n");
    expect(read("shared.txt")).toBe("from the pr\n");
    expect(parents()).toEqual([headSha, git(origin, "rev-parse", "main")]);
    expect(git(workdir, "log", "-1", "--format=%an <%ae> %cn %s")).toBe(
      "Crew <crew@example.com> Crew chore: merge main into pr-7",
    );
    expect(git(origin, "rev-parse", "pr/7")).toBe(headSha);
    expect(git(origin, "branch", "--list", "nightshift/*")).toBe("");
    expectTidy();
  });

  it("notices a PR that changes nothing main does not have", async () => {
    moveMain("shared.txt", "from the pr\n");

    expect(await sync(mustNotRun)).toMatchObject({ status: "merged", emptyAgainstMain: true });
  });

  it("finds a fork's commits under the pull request's own ref", async () => {
    git(origin, "update-ref", "refs/pull/7/head", headSha);
    git(origin, "checkout", "-q", "main");
    git(origin, "branch", "-q", "-D", "pr/7");

    expect(await sync(mustNotRun)).toMatchObject({ status: "up-to-date" });
  });
});

describe("with a conflict", () => {
  beforeEach(() => {
    moveMain("shared.txt", "from main\n");
    commitFile("new.txt", "new\n");
  });

  it("commits what Tirion resolved", async () => {
    const result = await sync(resolveBoth);

    expect(result).toMatchObject({
      status: "resolved",
      conflictedFiles: ["shared.txt"],
      emptyAgainstMain: false,
      tirion: { status: "succeeded" },
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toContain("- shared.txt");
    expect(tasks[0]).not.toContain("new.txt");
    expect(read("shared.txt")).toBe("from both\n");
    expect(read("new.txt")).toBe("new\n");
    expect(parents()).toEqual([headSha, git(origin, "rev-parse", "main")]);
    expectTidy();
  });

  it("accepts a resolution Tirion staged, deletion included", async () => {
    const result = await sync(fakeTirion(() => git(workdir, "rm", "-q", "-f", "shared.txt")));

    expect(result.status).toBe("resolved");
    expect(existsSync(join(workdir, "shared.txt"))).toBe(false);
    expectTidy();
  });

  it.each<[string, () => void, TirionStatus?]>([
    ["leaves the conflict as it was", () => undefined],
    ["leaves one marker behind", () => write("shared.txt", "from both\n>>>>>>> main\n")],
    ["edits another file", () => {
      write("shared.txt", "from both\n");
      write("other.txt", "changed\n");
    }],
    ["adds a file", () => {
      write("shared.txt", "from both\n");
      write("notes.txt", "notes\n");
    }],
    ["commits by itself", () => {
      write("shared.txt", "from both\n");
      git(workdir, "commit", "-q", "-a", "-m", "mine");
    }],
    ["reports failure", () => write("shared.txt", "from both\n"), "failed"],
  ])("is unresolved when Tirion %s", async (_what, work, status) => {
    const result = await sync(fakeTirion(work, status));

    expect(result).toMatchObject({
      status: "unresolved",
      conflictedFiles: ["shared.txt"],
      emptyAgainstMain: false,
      tirion: { status: status ?? "succeeded" },
    });
    expect(git(workdir, "rev-parse", "HEAD")).toBe(headSha);
    expect(read("other.txt")).toBe("other\n");
    expectTidy();
  });

  it("gives the same result when run twice", async () => {
    const first = await sync(resolveBoth);
    const tree = git(workdir, "rev-parse", "HEAD^{tree}");

    expect(await sync(resolveBoth)).toEqual(first);
    expect(git(workdir, "rev-parse", "HEAD^{tree}")).toBe(tree);
    expect(parents()).toEqual([headSha, git(origin, "rev-parse", "main")]);
  });

  it("recovers from a kill in the middle of a merge", async () => {
    const killed = () => Promise.reject(new Error("killed"));
    await expect(sync(killed)).rejects.toThrow("killed");
    expect(existsSync(join(workdir, ".git", "MERGE_HEAD"))).toBe(true);
    write("half-done.txt", "left over\n");
    writeFileSync(join(workdir, ".git", "index.lock"), "");
    mkdirSync(`${workdir}.partial`);

    expect((await sync(resolveBoth)).status).toBe("resolved");
    expect(existsSync(join(workdir, "half-done.txt"))).toBe(false);
    expectTidy();
  });
});

describe("when git fails", () => {
  it("refuses to reset a clone of some other repository", async () => {
    await sync(mustNotRun);

    await expect(sync(mustNotRun, { repoUrl: join(dir, "elsewhere") })).rejects.toThrow("not of");
  });

  it("reports a merge that cannot start", async () => {
    git(origin, "checkout", "-q", "--orphan", "unrelated");
    const unrelated = commitFile("shared.txt", "unrelated\n");

    await expect(sync(mustNotRun, { headSha: unrelated })).rejects.toThrow("git merge failed");
  });
});
