import { setTimeout as delay } from "node:timers/promises";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isRecord } from "../scout/files.js";
import type { PrResult } from "../types.js";

/** Runs `gh` with the arguments, gives it `input` on standard input, and returns its output. */
export type GhRunner = (args: string[], input?: string) => Promise<string>;

export interface OpenPr {
  number: number;
  title: string;
  headBranch: string;
  headSha: string;
  baseBranch: string;
  createdAt: string;
}

export interface RepairPr {
  branch: string;
  base: string;
  title: string;
  body: string;
}

/** Each operation is safe to run twice. `repo` is "owner/name". Failures are thrown. */
export interface GitHub {
  /** The open pull requests, without the crew's own repair pull requests. */
  listOpenPrs(repo: string): Promise<OpenPr[]>;
  /** The current commit of the default branch. */
  getMainSha(repo: string): Promise<string>;
  /** The tree of a commit: two commits with the same tree have the same files. */
  getTreeSha(repo: string, sha: string): Promise<string>;
  /** Creates the crew's comment for `marker`, or edits it when it exists. */
  upsertComment(repo: string, pr: number, marker: string, body: string): Promise<void>;
  /** Leaves the pull request with this verdict's label and no other crew label. */
  setVerdictLabel(repo: string, pr: number, verdict: PrResult["verdict"]): Promise<void>;
  /** Updates the open pull request from `branch`, or opens a draft. Returns its number. */
  openOrUpdateRepairPr(repo: string, repair: RepairPr): Promise<number>;
}

const CREW_BRANCH_PREFIX = "nightshift/";
const GH_TIMEOUT_MS = 2 * 60 * 1000;
const LIST_LIMIT = "1000";

// Fixed places, not PATH: a writable folder on PATH could hold another program named gh, which
// would then run with the crew's GitHub token.
const GH_PLACES = ["/usr/bin/gh", "/usr/local/bin/gh", "/opt/homebrew/bin/gh"];

const LABEL_COLORS: Record<PrResult["verdict"], string> = {
  ready: "0e8a16",
  repaired: "1d76db",
  "needs-human": "d93f0b",
  outdated: "cccccc",
};
const CREW_LABELS = Object.keys(LABEL_COLORS).map(labelFor);

export function findGh(places = GH_PLACES): string {
  const found = places.find((place) => existsSync(place));
  if (found === undefined) throw new Error(`gh is not installed in any of ${places.join(", ")}`);
  return found;
}

export const runGh: GhRunner = (args, input = "") =>
  new Promise((resolve, reject) => {
    const child = execFile(
      findGh(),
      args,
      {
        timeout: GH_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        // Nobody is there to answer a prompt during a night run.
        env: { ...process.env, GH_PROMPT_DISABLED: "1" },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    // If gh exits without reading its input, the callback above reports why.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });

export interface RetryOptions {
  /** Waits this many seconds. Tests replace it, so that they do not really wait. */
  wait?: (seconds: number) => Promise<unknown>;
  /** Told about each retry, for the log. */
  note?: (message: string) => void;
}

export function createGitHub(
  run: GhRunner = runGh,
  { wait = (seconds) => delay(seconds * 1000), note }: RetryOptions = {},
): GitHub {
  /**
   * Runs one operation, so that any failure inside it says what the crew was doing. A failure that looks
   * like GitHub or the network being away for a moment is tried again, after 10, 30 and 90 seconds.
   */
  async function named<T>(operation: string, work: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const waitSec = RETRY_WAITS_SEC[attempt];
        if (waitSec === undefined || !TRANSIENT.test(reason)) {
          throw new Error(`Could not ${operation}: ${reason}`, { cause: error });
        }
        note?.(`github: could not ${operation} (${reason.slice(0, 120)}); trying again in ${waitSec} s, retry ${attempt + 1} of ${RETRY_WAITS_SEC.length}`);
        await wait(waitSec);
      }
    }
  }

  async function readJson(args: string[]): Promise<unknown> {
    return parseJson(await run(args));
  }

  async function send(method: "POST" | "PATCH", path: string, body: unknown): Promise<unknown> {
    const args = ["api", "--method", method, path, "--input", "-"];
    return parseJson(await run(args, JSON.stringify(body)));
  }

  /** Every item of a paginated REST list. */
  async function readAll(path: string): Promise<Record<string, unknown>[]> {
    const pages = await readJson(["api", "--paginate", "--slurp", `${path}?per_page=100`]);
    if (!Array.isArray(pages)) throw new Error("gh did not return a list of pages");
    return pages.flatMap(asRecords);
  }

  async function ensureLabel(repo: string, verdict: PrResult["verdict"]): Promise<void> {
    const label = labelFor(verdict);
    const existing = await readAll(`repos/${repo}/labels`);
    if (existing.some((item) => textOf(item, "name") === label)) return;
    // --force makes this succeed even if another run created the label just now.
    await run([
      ...["label", "create", label, "--repo", repo],
      ...["--color", LABEL_COLORS[verdict], "--description", "PR Goalie verdict", "--force"],
    ]);
  }

  return {
    listOpenPrs: (repo) =>
      named(`list open pull requests of ${repo}`, async () => {
        const prs = asRecords(
          await readJson([
            ...["pr", "list", "--repo", repo, "--state", "open", "--limit", LIST_LIMIT],
            ...["--json", "number,title,headRefName,headRefOid,baseRefName,createdAt"],
          ]),
        );
        return prs
          .map((pr) => ({
            number: numberOf(pr, "number"),
            title: textOf(pr, "title"),
            headBranch: textOf(pr, "headRefName"),
            headSha: textOf(pr, "headRefOid"),
            baseBranch: textOf(pr, "baseRefName"),
            createdAt: textOf(pr, "createdAt"),
          }))
          .filter((pr) => !pr.headBranch.startsWith(CREW_BRANCH_PREFIX));
      }),

    getMainSha: (repo) =>
      named(`read the main commit of ${repo}`, async () =>
        textOf(asRecord(await readJson(["api", `repos/${repo}/commits/HEAD`])), "sha"),
      ),

    getTreeSha: (repo, sha) =>
      named(`read the tree of ${sha} in ${repo}`, async () => {
        const commit = asRecord(await readJson(["api", `repos/${repo}/git/commits/${sha}`]));
        return textOf(asRecord(commit.tree), "sha");
      }),

    upsertComment: (repo, pr, marker, body) =>
      named(`write the ${marker} comment on ${repo}#${pr}`, async () => {
        const tag = `<!-- pr-goalie:${marker} -->`;
        const comments = await readAll(`repos/${repo}/issues/${pr}/comments`);
        // At the start only: a reply that quotes the crew's comment has the marker further in.
        const existing = comments.find((comment) => textOf(comment, "body").startsWith(tag));
        const content = { body: `${tag}\n${body}` };
        if (existing === undefined) {
          await send("POST", `repos/${repo}/issues/${pr}/comments`, content);
        } else {
          const id = numberOf(existing, "id");
          await send("PATCH", `repos/${repo}/issues/comments/${id}`, content);
        }
      }),

    setVerdictLabel: (repo, pr, verdict) =>
      named(`set the ${verdict} label on ${repo}#${pr}`, async () => {
        const wanted = labelFor(verdict);
        const path = `repos/${repo}/issues/${pr}/labels`;
        const current = (await readAll(path)).map((label) => textOf(label, "name"));
        if (!current.includes(wanted)) {
          await ensureLabel(repo, verdict);
          await send("POST", path, { labels: [wanted] });
        }
        for (const label of CREW_LABELS) {
          if (label === wanted || !current.includes(label)) continue;
          await run(["api", "--method", "DELETE", `${path}/${encodeURIComponent(label)}`]);
        }
      }),

    openOrUpdateRepairPr: (repo, { branch, base, title, body }) =>
      named(`open or update the repair pull request from ${branch} in ${repo}`, async () => {
        const open = asRecords(
          await readJson([
            ...["pr", "list", "--repo", repo, "--state", "open", "--head", branch],
            ...["--json", "number,isCrossRepository"],
          ]),
        );
        // --head also matches a branch of the same name in someone's fork.
        const existing = open.find((pr) => pr.isCrossRepository === false);
        if (existing !== undefined) {
          const number = numberOf(existing, "number");
          await send("PATCH", `repos/${repo}/pulls/${number}`, { title, body });
          return number;
        }
        const content = { title, body, head: branch, base, draft: true };
        return numberOf(asRecord(await send("POST", `repos/${repo}/pulls`, content)), "number");
      }),
  };
}

// GitHub or the network failing for a moment. Every operation here can be done again safely: each one
// looks at what is there before it writes.
const TRANSIENT =
  /HTTP 50[0234]|No server is currently available|timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|could not resolve host|connection (reset|refused)|TLS handshake|unexpected EOF/i;
const RETRY_WAITS_SEC = [10, 30, 90];

function labelFor(verdict: string): string {
  return `nightshift:${verdict}`;
}

function parseJson(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error(`gh did not return JSON: ${output.slice(0, 200)}`);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("gh did not return an object where one was expected");
  return value;
}

function asRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error("gh did not return a list");
  return value.map(asRecord);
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
