import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  adviseMergeOrder,
  changedSince,
  checkMergeOrder,
  describeMergeOrder,
  type MergeCandidate,
  overlappingPairs,
} from "../../src/night/merge-order.js";
import { makeRepo } from "../scout/fixture.js";

const candidate = (pr: number, ...files: string[]): MergeCandidate => ({ pr, commit: `c${pr}`, files });

describe("overlappingPairs", () => {
  it("pairs only the pull requests that change a file in common", () => {
    const pairs = overlappingPairs([candidate(1, "a", "b"), candidate(2, "b"), candidate(3, "c"), candidate(4, "a")]);
    expect(pairs.map(([a, b]) => [a.pr, b.pr])).toEqual([[1, 2], [1, 4]]);
  });
});

describe("adviseMergeOrder", () => {
  it("groups those that conflict and puts the one with the fewest conflicts first", () => {
    const advice = adviseMergeOrder([5, 1, 2, 3, 4], [[2, 1], [1, 3], [4, 5]], 4, null);
    expect(advice).toEqual({
      prs: [5, 1, 2, 3, 4],
      pairsChecked: 4,
      capped: null,
      conflicts: [[1, 2], [1, 3], [4, 5]],
      free: [],
      groups: [[4, 5], [1, 2, 3]],
      order: [2, 3, 4, 5, 1],
    });
    expect(describeMergeOrder(advice)).toEqual({
      summary: "0 of 5 can be merged in any order.",
      groups: [
        "These conflict with each other: #4, #5. Merge one, then bring the others up to date.",
        "These conflict with each other: #1, #2, #3. Merge one, then bring the others up to date.",
      ],
    });
  });

  it("says when a cap kept pairs from being tested", () => {
    const advice = adviseMergeOrder([1, 2], [], 0, "only 300 of 301 pairs were tested");
    expect(advice.free).toEqual([1, 2]);
    expect(describeMergeOrder(advice).summary).toBe("2 of 2 can be merged in any order, as far as was tested: only 300 of 301 pairs were tested.");
  });
});

describe("checkMergeOrder", () => {
  it("tests pairs with merge-tree, changes nothing, and writes merge-order.json", async () => {
    const repo = await makeRepo();
    const git = (...args: string[]) =>
      execFileSync("/usr/bin/git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
        cwd: repo, encoding: "utf8", env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      }).trim();
    const commitOn = async (branch: string, file: string, text: string) => {
      git("checkout", "-q", "-B", branch, "main");
      await writeFile(join(repo, file), text);
      git("add", ".");
      git("commit", "-qm", branch);
      return git("rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    await writeFile(join(repo, "same.txt"), "base\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const one = await commitOn("one", "same.txt", "one\n");
    const two = await commitOn("two", "same.txt", "two\n");
    const three = await commitOn("three", "other.txt", "three\n");
    git("checkout", "-q", "main");
    const head = git("rev-parse", "HEAD");

    expect(await changedSince(repo, "main", one)).toEqual(["same.txt"]);
    const candidates = [
      { pr: 1, commit: one, files: ["same.txt"] },
      { pr: 2, commit: two, files: ["same.txt"] },
      { pr: 3, commit: three, files: ["other.txt"] },
    ];
    const advice = await checkMergeOrder({ candidates, checkout: repo, runDir: repo });
    expect(advice).toMatchObject({ pairsChecked: 1, conflicts: [[1, 2]], free: [3], groups: [[1, 2]], order: [3, 1, 2] });
    expect(JSON.parse(await readFile(join(repo, "merge-order.json"), "utf8"))).toEqual(advice);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("status", "--porcelain")).toBe("?? merge-order.json");

    let clock = 0;
    const late = await checkMergeOrder({ candidates, checkout: repo, runDir: repo, now: () => (clock += 11 * 60_000) });
    expect(late).toMatchObject({ pairsChecked: 0, capped: "the 10 minutes were up after 0 of 1 pairs" });
    const many = Array.from({ length: 26 }, (_, index) => ({ pr: index, commit: one, files: ["same.txt"] }));
    expect((await checkMergeOrder({ candidates: many, checkout: repo, runDir: repo })).capped).toBe("only 300 of 325 pairs were tested");
  });
});
