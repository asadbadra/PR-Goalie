import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord, readIfExists } from "../scout/files.js";
import { cleanText } from "./clean-text.js";
import { runProgram, type ProgramRunner } from "./run-program.js";

export interface MirrorOptions {
  /** The open-source project, as "owner/repo". It is only ever listed and fetched. */
  source: string;
  /** Our own copy of it, as "owner/repo". */
  target: string;
  /** Where the fetched code is kept between runs. */
  workdir: string;
  /** How many open pull requests to look at, newest first. */
  limit?: number;
  /** Without this, nothing is pushed and no pull request is opened. */
  execute?: boolean;
  run?: ProgramRunner;
  print?: (line: string) => void;
  recordDir?: string;
  /** The address git uses for a repository. */
  urlOf?: (repo: string) => string;
}

export interface MirrorOutcome {
  number: number;
  /** `planned` is what a dry run reports in place of `mirrored`. */
  status: "mirrored" | "planned" | "skipped" | "failed";
  detail: string;
}

interface SourcePr {
  number: number;
  title: string;
  body: string;
  author: string;
}

/** What was mirrored: the source's pull request number, and the target's. */
type MirrorRecord = Record<string, { pr: number }>;

const DEFAULT_LIMIT = 1000;
const SOURCE_MAIN = "refs/source/main";
// GitHub's own limits are 256 and 65,536 characters.
const MAX_TITLE = 256;
const MAX_BODY = 60_000;

// Not the contributor's name and email: GitHub would link the commit to their account.
const IDENTITY = { name: "PR Goalie mirror", email: "mirror@pr-goalie.invalid" };

/** Recreates the source's open pull requests in the target, without notifying anyone there. */
export async function mirrorPrs(options: MirrorOptions): Promise<MirrorOutcome[]> {
  const { source, target, execute = false, print = console.log, run = runProgram } = options;
  const { urlOf = (repo) => `https://github.com/${repo}.git` } = options;
  const recordDir = options.recordDir ?? join("state", "mirror");
  const recordPath = join(recordDir, `${encodeURIComponent(target)}.json`);

  const base = await checkRepositories(run, source, target);
  const gitDir = join(options.workdir, `${encodeURIComponent(source)}.git`);
  const git: Git = async (args, extra) =>
    (await run("git", [`--git-dir=${gitDir}`, ...args], extra)).trim();

  await run("git", ["init", "--quiet", "--bare", gitDir]);
  await git(["fetch", "--quiet", "--no-tags", urlOf(source), `+HEAD:${SOURCE_MAIN}`]);
  const prs = await listSourcePrs(run, source, options.limit ?? DEFAULT_LIMIT);
  const branches = await listMirrorBranches(git, urlOf(target));
  const record = await loadRecord(recordPath);

  async function mirrorOne(pr: SourcePr): Promise<Omit<MirrorOutcome, "number">> {
    const branch = `pr/${pr.number}`;
    const recorded = record[pr.number];
    if (recorded) return { status: "skipped", detail: `already mirrored as #${recorded.pr}` };

    const pushed = branches.has(branch);
    // A branch without a pull request means an earlier run was stopped between the two.
    const opened = pushed ? await findMirrorPr(run, target, branch) : undefined;
    if (opened !== undefined) {
      if (execute) await saveRecord(recordPath, record, pr.number, opened);
      return { status: "skipped", detail: `already mirrored as #${opened}` };
    }

    const title = `[mirror #${pr.number}] ${cleanText(pr.title)}`.slice(0, MAX_TITLE);
    if (!pushed) {
      const commit = await createMirrorCommit(git, urlOf(source), pr);
      await git(["update-ref", `refs/heads/${branch}`, commit]);
    }
    if (!execute) return { status: "planned", detail: `would open "${title}" from ${branch}` };

    if (!pushed) {
      await git(["push", "--quiet", urlOf(target), `refs/heads/${branch}:refs/heads/${branch}`]);
    }
    const body = `${cleanText(pr.body).slice(0, MAX_BODY)}\n\n${creditLine(source, pr)}`;
    const content = JSON.stringify({ title, body, head: branch, base });
    const created = parseObject(
      await run("gh", ["api", "--method", "POST", `repos/${target}/pulls`, "--input", "-"], {
        input: content,
      }),
    );
    const number = numberOf(created, "number");
    await saveRecord(recordPath, record, pr.number, number);
    return { status: "mirrored", detail: `opened #${number} from ${branch}` };
  }

  const outcomes: MirrorOutcome[] = [];
  for (const pr of prs) {
    const outcome: MirrorOutcome = {
      number: pr.number,
      ...(await mirrorOne(pr).catch((error: unknown) => ({
        status: "failed" as const,
        detail: error instanceof Error ? error.message.trim() : String(error),
      }))),
    };
    outcomes.push(outcome);
    print(`${source} no. ${pr.number}: ${outcome.status}, ${outcome.detail}`);
  }
  if (!execute) print("Dry run: nothing was pushed or opened. Add --execute to do it.");
  return outcomes;
}

type Git = (args: string[], options?: Parameters<ProgramRunner>[2]) => Promise<string>;

/** Refuses to continue when both names mean one repository. Returns the target's default branch. */
async function checkRepositories(
  run: ProgramRunner,
  source: string,
  target: string,
): Promise<string> {
  for (const repo of [source, target]) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`"${repo}" is not an owner/repo name`);
  }
  refuseSame(source, target);
  // Asking GitHub also catches a renamed repository, whose old name still works.
  const sourceInfo = parseObject(await run("gh", ["api", `repos/${source}`]));
  const targetInfo = parseObject(await run("gh", ["api", `repos/${target}`]));
  refuseSame(textOf(sourceInfo, "full_name"), textOf(targetInfo, "full_name"));
  return textOf(targetInfo, "default_branch");
}

function refuseSame(source: string, target: string): void {
  if (source.toLowerCase() === target.toLowerCase()) {
    throw new Error(`source and target are the same repository: ${source}`);
  }
}

async function listSourcePrs(
  run: ProgramRunner,
  source: string,
  limit: number,
): Promise<SourcePr[]> {
  const output = await run("gh", [
    ...["pr", "list", "--repo", source, "--state", "open", "--limit", String(limit)],
    ...["--json", "number,title,body,author"],
  ]);
  return parseList(output).map((pr) => ({
    number: numberOf(pr, "number"),
    title: textOf(pr, "title"),
    body: textOf(pr, "body"),
    author: textOf(isRecord(pr.author) ? pr.author : {}, "login"),
  }));
}

async function listMirrorBranches(git: Git, targetUrl: string): Promise<Set<string>> {
  const output = await git(["ls-remote", targetUrl, "refs/heads/pr/*"]);
  const names = output.split("\n").map((line) => line.split("\t")[1]?.replace("refs/heads/", ""));
  return new Set(names.filter((name) => name !== undefined));
}

async function findMirrorPr(
  run: ProgramRunner,
  target: string,
  branch: string,
): Promise<number | undefined> {
  const output = await run("gh", [
    ...["pr", "list", "--repo", target, "--state", "all", "--head", branch, "--json", "number"],
  ]);
  const [found] = parseList(output);
  return found && numberOf(found, "number");
}

/** One commit with the pull request's content, on the commit where it left the source's main. */
async function createMirrorCommit(git: Git, sourceUrl: string, pr: SourcePr): Promise<string> {
  const head = `refs/source/pull/${pr.number}`;
  await git(["fetch", "--quiet", "--no-tags", sourceUrl, `+refs/pull/${pr.number}/head:${head}`]);
  const parent = await git(["merge-base", head, SOURCE_MAIN]).catch((error: unknown) => {
    throw new Error("it has no merge base with the source's default branch", { cause: error });
  });
  // The original date, so a second run makes the same commit.
  const date = await git(["show", "--no-patch", "--format=%cI", head]);
  return git(["commit-tree", `${head}^{tree}`, "-p", parent, "-F", "-"], {
    input: `${cleanText(pr.title)}\n`,
    env: {
      GIT_AUTHOR_NAME: IDENTITY.name,
      GIT_AUTHOR_EMAIL: IDENTITY.email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: IDENTITY.name,
      GIT_COMMITTER_EMAIL: IDENTITY.email,
      GIT_COMMITTER_DATE: date,
    },
  });
}

function creditLine(source: string, pr: SourcePr): string {
  return `Mirrored from ${source}, pull request no. ${pr.number}. Original author: ${pr.author}.`;
}

async function loadRecord(path: string): Promise<MirrorRecord> {
  const text = await readIfExists(path);
  return text === null ? {} : (JSON.parse(text) as MirrorRecord);
}

/** Adds one pull request and saves, through a rename so a kill cannot leave half a file. */
async function saveRecord(
  path: string,
  record: MirrorRecord,
  sourceNumber: number,
  pr: number,
): Promise<void> {
  record[sourceNumber] = { pr };
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(`${path}.tmp`, `${JSON.stringify(record, null, 2)}\n`, { flush: true });
  await rename(`${path}.tmp`, path);
}

function parseObject(output: string): Record<string, unknown> {
  const value: unknown = JSON.parse(output);
  if (!isRecord(value)) throw new Error("gh did not return an object");
  return value;
}

function parseList(output: string): Record<string, unknown>[] {
  const value: unknown = JSON.parse(output);
  if (!Array.isArray(value) || !value.every(isRecord)) throw new Error("gh did not return a list");
  return value;
}

function textOf(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== "string") throw new Error(`gh returned no text for ${field}`);
  return value;
}

function numberOf(record: Record<string, unknown>, field: string): number {
  const value = record[field];
  if (typeof value !== "number") throw new Error(`gh returned no number for ${field}`);
  return value;
}
