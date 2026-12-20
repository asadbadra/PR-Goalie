import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mirrorPrs, type MirrorOptions } from "../../src/tools/mirror.js";
import { parseMirrorArgs } from "../../src/tools/mirror-cli.js";
import { findProgram, runProgram, type ProgramRunner } from "../../src/tools/run-program.js";
import { makeRepo } from "../scout/fixture.js";

const SOURCE = "upstream/project";
const TARGET = "crew/project";

beforeEach(() => {
  // Keep the developer's own git settings out of the tests.
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_SYSTEM", "/dev/null");
  for (const role of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${role}_NAME`, "Contributor");
    vi.stubEnv(`GIT_${role}_EMAIL`, "contributor@example.com");
  }
});

afterEach(() => vi.unstubAllEnvs());

const git = async (...args: string[]) => (await runProgram("git", args)).trim();

/**
 * Two local bare repositories. In the source, main has moved on since PR 1 branched off, PR 2 has
 * no history in common with main, PR 3 cannot be fetched, and PR 4 is fine.
 */
async function makeRepositories() {
  const root = await makeRepo();
  const work = join(root, "work");
  const urls: Record<string, string> = {
    [SOURCE]: join(root, "source.git"),
    [TARGET]: join(root, "target.git"),
  };
  const inWork = (...args: string[]) => git("-C", work, ...args);
  const commit = async (file: string, text: string) => {
    await writeFile(join(work, file), text);
    await inWork("add", ".");
    await inWork("commit", "-qm", `change ${file}`);
    return inWork("rev-parse", "HEAD");
  };

  for (const url of Object.values(urls)) await git("init", "-q", "--bare", "-b", "main", url);
  await git("init", "-q", "-b", "main", work);
  const fork = await commit("a.txt", "one");
  await inWork("checkout", "-qb", "pr1");
  await commit("a.txt", "two");
  const head = await commit("b.txt", "new");
  await inWork("checkout", "-qb", "pr4", "main");
  await commit("c.txt", "new");
  await inWork("checkout", "-q", "--orphan", "pr2");
  await commit("d.txt", "unrelated");
  await inWork("checkout", "-q", "main");
  await commit("a.txt", "three");
  const pulls = [1, 2, 4].map((pr) => `pr${pr}:refs/pull/${pr}/head`);
  await inWork("push", "-q", urls[SOURCE]!, "main", ...pulls);
  await inWork("push", "-q", urls[TARGET]!, "main");

  const inTarget = (...args: string[]) => git("-C", urls[TARGET]!, ...args);
  const targetBranches = async () =>
    (await inTarget("for-each-ref", "--format=%(refname:short)", "refs/heads")).split("\n");
  return { root, urls, fork, head, inTarget, targetBranches };
}

function sourcePr(number: number, text: { title?: string; body?: string } = {}) {
  return { number, title: `Change ${number}`, body: "", author: { login: "octocat" }, ...text };
}

interface OpenedPr {
  title: string;
  body: string;
  head: string;
  base: string;
}

/** Real git on local repositories, and a fake GitHub for everything sent to `gh`. */
function makeRunner(prs: ReturnType<typeof sourcePr>[]) {
  const opened: OpenedPr[] = [];
  const gitCalls: string[][] = [];
  const failures = { open: 0 };
  const run: ProgramRunner = async (program, args, options) => {
    if (program === "git") {
      gitCalls.push(args);
      return runProgram(program, args, options);
    }
    const command = args.join(" ");
    if (command === `api repos/${SOURCE}` || command === `api repos/${TARGET}`) {
      return JSON.stringify({ full_name: command.slice("api repos/".length), default_branch: "main" });
    }
    if (command.startsWith(`pr list --repo ${SOURCE} --state open`)) return JSON.stringify(prs);
    if (command.startsWith(`pr list --repo ${TARGET} --state all --head`)) {
      const index = opened.findIndex(({ head }) => args.includes(head));
      return JSON.stringify(index < 0 ? [] : [{ number: 101 + index }]);
    }
    if (command === `api --method POST repos/${TARGET}/pulls --input -`) {
      if (failures.open-- > 0) throw new Error("HTTP 502");
      opened.push(JSON.parse(options?.input ?? "") as OpenedPr);
      return JSON.stringify({ number: 100 + opened.length });
    }
    throw new Error(`unexpected command: gh ${command}`);
  };
  return { run, opened, gitCalls, failures };
}

async function setup(prs = [sourcePr(1)]) {
  const repositories = await makeRepositories();
  const runner = makeRunner(prs);
  const lines: string[] = [];
  const recordDir = join(repositories.root, "state", "mirror");
  const mirror = (changes: Partial<MirrorOptions> = {}) =>
    mirrorPrs({
      source: SOURCE,
      target: TARGET,
      workdir: join(repositories.root, "mirror"),
      execute: true,
      run: runner.run,
      print: (line) => lines.push(line),
      recordDir,
      urlOf: (repo) => repositories.urls[repo]!,
      ...changes,
    });
  const readRecord = () => readFile(join(recordDir, "crew%2Fproject.json"), "utf8");
  return { ...repositories, ...runner, lines, mirror, readRecord };
}

describe("mirrorPrs", () => {
  it("pushes one commit with the head's content on the merge base, and opens the pull request", async () => {
    const pr = sourcePr(1, { title: "Fixes #7 for @bob", body: "See owner/repo#8, @bob" });
    const { mirror, opened, inTarget, urls, fork, head, readRecord } = await setup([pr]);

    expect(await mirror()).toEqual([
      { number: 1, status: "mirrored", detail: "opened #101 from pr/1" },
    ]);
    expect(await inTarget("log", "-1", "--format=%P", "pr/1")).toBe(fork);
    expect(await inTarget("rev-parse", "pr/1^{tree}")).toBe(
      await git("-C", urls[SOURCE]!, "rev-parse", `${head}^{tree}`),
    );
    // The contributor appears nowhere in the commit.
    expect(await inTarget("log", "-1", "--format=%an %ae %cn %ce %B", "pr/1")).toBe(
      "PR Goalie mirror mirror@pr-goalie.invalid PR Goalie mirror mirror@pr-goalie.invalid no. 7 for bob",
    );
    expect(opened).toEqual([
      {
        title: "[mirror #1] no. 7 for bob",
        body:
          "See owner/repo no. 8, bob\n\n" +
          "Mirrored from upstream/project, pull request no. 1. Original author: octocat.",
        head: "pr/1",
        base: "main",
      },
    ]);
    expect(JSON.parse(await readRecord())).toEqual({ "1": { pr: 101 } });
  });

  it("pushes and opens nothing in a dry run", async () => {
    const { mirror, opened, targetBranches, gitCalls, lines, readRecord } = await setup();
    expect(await mirror({ execute: undefined })).toEqual([
      { number: 1, status: "planned", detail: 'would open "[mirror #1] Change 1" from pr/1' },
    ]);
    expect(opened).toEqual([]);
    expect(await targetBranches()).toEqual(["main"]);
    expect(gitCalls.filter((args) => args.includes("push"))).toEqual([]);
    expect(lines.at(-1)).toContain("Dry run");
    await expect(readRecord()).rejects.toThrow("ENOENT");
  });

  it("skips what an earlier run mirrored, with or without its record", async () => {
    const { mirror, opened, gitCalls, root } = await setup();
    await mirror();
    const skipped = [{ number: 1, status: "skipped", detail: "already mirrored as #101" }];
    expect(await mirror()).toEqual(skipped);
    expect(await mirror({ recordDir: join(root, "empty") })).toEqual(skipped);
    expect(opened).toHaveLength(1);
    expect(gitCalls.filter((args) => args.includes("push"))).toHaveLength(1);
  });

  it("opens the missing pull request when an earlier run stopped after pushing", async () => {
    const { mirror, opened, failures, gitCalls } = await setup();
    failures.open = 1;
    expect(await mirror()).toEqual([{ number: 1, status: "failed", detail: "HTTP 502" }]);
    expect(await mirror()).toMatchObject([{ status: "mirrored" }]);
    expect(opened).toHaveLength(1);
    expect(gitCalls.filter((args) => args.includes("push"))).toHaveLength(1);
  });

  it("reports pull requests it cannot mirror and goes on", async () => {
    const { mirror, targetBranches, lines } = await setup([2, 3, 4].map((n) => sourcePr(n)));
    const outcomes = await mirror();
    expect(outcomes.map(({ status }) => status)).toEqual(["failed", "failed", "mirrored"]);
    expect(outcomes[0]?.detail).toContain("no merge base");
    expect(outcomes[1]?.detail).toContain("refs/pull/3/head");
    expect(lines).toHaveLength(3);
    expect(await targetBranches()).toEqual(["main", "pr/4"]);
  });

  it("only lists and fetches from the source", async () => {
    const { mirror, gitCalls, urls } = await setup();
    await mirror();
    const onSource = gitCalls.filter((args) => args.includes(urls[SOURCE]!));
    expect(onSource.map((args) => args[1])).toEqual(["fetch", "fetch"]);
  });
});

describe("the repository guard", () => {
  const refuse = (source: string, target: string, run: ProgramRunner) =>
    expect(mirrorPrs({ source, target, workdir: "unused", run })).rejects;

  it("refuses one repository under both names, before running anything", async () => {
    const run = vi.fn<ProgramRunner>();
    await refuse("Owner/Repo", "owner/repo", run).toThrow("the same repository");
    await refuse("owner", "owner/repo", run).toThrow('"owner" is not an owner/repo name');
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses a repository reached through its old name", async () => {
    const run = vi.fn<ProgramRunner>(async () =>
      JSON.stringify({ full_name: "new/name", default_branch: "main" }),
    );
    await refuse("old/name", "new/name", run).toThrow("the same repository");
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("parseMirrorArgs", () => {
  const required = ["--source", SOURCE, "--target", TARGET, "--workdir", "w"];

  it("is a dry run unless told otherwise", () => {
    expect(parseMirrorArgs(required)).toMatchObject({ source: SOURCE, execute: false });
    expect(parseMirrorArgs([...required, "--limit", "5", "--execute"])).toEqual({
      source: SOURCE,
      target: TARGET,
      workdir: "w",
      limit: 5,
      execute: true,
    });
  });

  it.each([
    [required.slice(2), "are required"],
    [[...required, "--limit", "0"], "--limit must be"],
    [[...required, "--exceute"], "--exceute"],
  ])("rejects %j", (args, message) => {
    expect(() => parseMirrorArgs(args)).toThrow(message);
  });
});

it("finds programs only in the fixed folders", async () => {
  const folder = await makeRepo({ git: "" });
  expect(findProgram("git", [join(folder, "missing"), folder])).toBe(join(folder, "git"));
  expect(() => findProgram("gh", [folder])).toThrow("gh is not installed");
});
