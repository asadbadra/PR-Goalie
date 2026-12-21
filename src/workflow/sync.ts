import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { git, gitFiles, snapshot, tryGit } from "../tools/git.js";
import type { TirionResult } from "../tools/tirion.js";

export interface SyncOptions {
  repoUrl: string;
  /** The crew's own clone. Anything uncommitted in it is thrown away. */
  workdir: string;
  pr: number;
  headSha: string;
  mainBranch: string;
  /** Who the merge commit is by. */
  author: { name: string; email: string };
  runTirion: (task: string, checkout: string) => Promise<TirionResult>;
}

export interface SyncResult {
  status: "up-to-date" | "merged" | "resolved" | "unresolved";
  /** The crew's branch. When unresolved, it is at the PR's own head commit. */
  branch: string;
  conflictedFiles: string[];
  /** The PR changes nothing that main does not already have. */
  emptyAgainstMain: boolean;
  /** Set when Tirion was asked to resolve conflicts. */
  tirion?: TirionResult;
}

/**
 * Merges main into the crew's own branch for a PR, with Tirion resolving any conflicts. It starts over
 * from the PR's head commit every time, so it can be repeated after a kill. Throws when git itself
 * fails, for example when the repository cannot be reached.
 */
export async function syncPr(options: SyncOptions): Promise<SyncResult> {
  const { pr, headSha, author } = options;
  const workdir = resolve(options.workdir);
  const branch = `nightshift/pr-${pr}`;
  const main = `refs/remotes/origin/${options.mainBranch}`;

  await openClone(options.repoUrl, workdir);
  await fetchCommits(workdir, pr, headSha);
  await startBranch(workdir, branch, headSha);

  const finish = async (
    status: SyncResult["status"],
    conflictedFiles: string[] = [],
    tirion?: TirionResult,
  ): Promise<SyncResult> => ({
    status,
    branch,
    conflictedFiles,
    emptyAgainstMain:
      status !== "unresolved" && (await succeeds(workdir, ["diff", "--quiet", main, "HEAD"])),
    ...(tirion && { tirion }),
  });
  // Given to the merge as well as the commit: git refuses to start a merge without a committer, and
  // the machine running the night may have no name and email set.
  const identity = {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
  const commit = () =>
    git(workdir, ["commit", "--quiet", "-m", `chore: merge main into pr-${pr}`], identity);

  if (await succeeds(workdir, ["merge-base", "--is-ancestor", main, "HEAD"])) {
    return finish("up-to-date");
  }

  const merge = await tryGit(workdir, ["merge", "--no-commit", "--no-ff", main], identity);
  if (merge.code === 0) {
    await commit();
    return finish("merged");
  }
  const conflicted = await gitFiles(workdir, ["diff", "--name-only", "--diff-filter=U", "-z"]);
  if (conflicted.length === 0) {
    throw new Error(`git merge failed: ${merge.stderr.trim() || merge.stdout.trim()}`);
  }

  const before = await snapshot(workdir);
  const tirion = await options.runTirion(conflictTask(conflicted), workdir);
  const resolved =
    tirion.status === "succeeded" &&
    (await stillMerging(workdir, branch, headSha, main)) &&
    (await isClean(workdir, conflicted));
  if (resolved) {
    const after = await snapshot(workdir);
    const changed = await gitFiles(workdir, [
      "diff", "--name-only", "--no-renames", "-z", before, after,
    ]);
    if (changed.every((file) => conflicted.includes(file))) {
      // Commit exactly the files that were checked, whatever Tirion did or did not stage.
      await git(workdir, ["read-tree", after]);
      await commit();
      return finish("resolved", conflicted, tirion);
    }
  }
  await startBranch(workdir, branch, headSha);
  return finish("unresolved", conflicted, tirion);
}

function conflictTask(files: readonly string[]): string {
  return [
    "A merge of main into this pull request's branch has stopped on conflicts in these files:",
    ...files.map((file) => `- ${file}`),
    "",
    "Resolve every conflict, keeping the intent of both sides. Leave no conflict markers.",
    "Do not change files that are not in conflict.",
    "Do not commit.",
  ].join("\n");
}

/** Makes sure `workdir` is a clone of `repoUrl`, free of locks left by a killed git. */
export async function openClone(repoUrl: string, workdir: string): Promise<void> {
  const gitDir = join(workdir, ".git");
  if (!existsSync(gitDir)) {
    // Cloned next door and then renamed, so a kill cannot leave half a clone in place.
    const partial = `${workdir}.partial`;
    await rm(partial, { recursive: true, force: true });
    await mkdir(dirname(workdir), { recursive: true });
    await git(dirname(workdir), ["clone", "--quiet", "--no-checkout", "--", repoUrl, partial]);
    await rename(partial, workdir);
    return;
  }
  // This folder is about to be reset, so be sure it is ours.
  const { stdout } = await tryGit(workdir, ["config", "--get", "remote.origin.url"]);
  if (stdout.trim() !== repoUrl) {
    throw new Error(`${workdir} is a clone of ${stdout.trim() || "nothing"}, not of ${repoUrl}.`);
  }
  await removeLocks(workdir);
}

/** Removes the locks a killed git leaves behind. Only for a clone nothing else is using. */
export async function removeLocks(workdir: string): Promise<void> {
  const gitDir = join(workdir, ".git");
  const refs = await readdir(join(gitDir, "refs"), { recursive: true });
  const names = [...(await readdir(gitDir)), ...refs.map((name) => join("refs", name))];
  for (const name of names.filter((entry) => entry.endsWith(".lock"))) {
    await rm(join(gitDir, name), { force: true });
  }
}

export async function fetchBranches(workdir: string): Promise<void> {
  await git(workdir, ["fetch", "--quiet", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*"]);
}

async function fetchCommits(workdir: string, pr: number, headSha: string): Promise<void> {
  await fetchBranches(workdir);
  if (!(await succeeds(workdir, ["cat-file", "-e", `${headSha}^{commit}`]))) {
    // A PR from a fork is on no branch here, but GitHub keeps its commits under this name.
    await git(workdir, ["fetch", "--quiet", "origin", `refs/pull/${pr}/head`]);
  }
}

/** Drops any unfinished merge and uncommitted change, and puts the crew's branch at a commit. */
export async function startBranch(workdir: string, branch: string, headSha: string): Promise<void> {
  await git(workdir, ["reset", "--quiet", "--hard"]);
  await git(workdir, ["checkout", "--quiet", "--force", "--no-track", "-B", branch, headSha]);
  await git(workdir, ["clean", "--quiet", "-ffd"]);
}

/** Tirion was told not to commit. This also notices a switched branch or an aborted merge. */
async function stillMerging(
  workdir: string,
  branch: string,
  headSha: string,
  main: string,
): Promise<boolean> {
  const current = await tryGit(workdir, ["symbolic-ref", "HEAD"]);
  const commits = await tryGit(workdir, ["rev-parse", "HEAD", "MERGE_HEAD"]);
  const mainSha = await git(workdir, ["rev-parse", main]);
  return (
    current.stdout.trim() === `refs/heads/${branch}` &&
    commits.stdout.trim() === `${headSha}\n${mainSha}`
  );
}

/** No conflict markers left in `files`, and nothing for `git diff --check` to complain about. */
async function isClean(workdir: string, files: readonly string[]): Promise<boolean> {
  for (const file of files) {
    const path = join(workdir, file);
    // Deleting the file can be the right answer.
    if (!existsSync(path)) continue;
    if (/^(?:<{7}|\|{7}|>{7})(?: |\r?$)/m.test(await readFile(path, "utf8"))) return false;
  }
  // Against HEAD, so it sees the same changes whether or not Tirion staged them. Windows line endings
  // are not a fault.
  return succeeds(workdir, [
    "-c", "core.whitespace=cr-at-eol", "diff", "--check", "HEAD", "--",
    ...files.map((file) => `:(literal)${file}`),
  ]);
}

async function succeeds(workdir: string, args: readonly string[]): Promise<boolean> {
  return (await tryGit(workdir, args)).code === 0;
}
