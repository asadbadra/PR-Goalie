import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import type { GhRunner } from "../../src/tools/github.js";

export const REPO = "crew/target";

interface FakePr {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
  labels: string[];
  comments: { id: number; body: string }[];
}

/** A bare git repository with pull requests, and a `gh` that knows them. Nothing touches the network. */
export class FakeTarget {
  readonly dir = mkdtempSync(join(tmpdir(), "goalie-night-"));
  readonly url = join(this.dir, "target.git");
  readonly prs: FakePr[] = [];
  /** Every gh call that changes something. */
  readonly writes: string[] = [];
  private readonly work = join(this.dir, "author");
  private readonly labels = new Set<string>();
  private nextComment = 1;

  constructor(files: Record<string, string>) {
    onTestFinished(() => rmSync(this.dir, { recursive: true, force: true, maxRetries: 5 }));
    this.git(this.dir, "init", "-q", "--bare", "-b", "main", this.url);
    this.git(this.dir, "init", "-q", "-b", "main", this.work);
    this.git(this.work, "remote", "add", "origin", this.url);
    this.commit("main", files);
  }

  git(cwd: string, ...args: string[]): string {
    const identity = ["-c", "user.name=Author", "-c", "user.email=author@example.com"];
    return execFileSync("/usr/bin/git", [...identity, ...args], {
      cwd,
      encoding: "utf8",
      env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  }

  /** Adds a commit to a branch and pushes it. A new branch starts at main. */
  commit(branch: string, files: Record<string, string>): string {
    if (this.git(this.work, "branch", "--show-current") !== branch) {
      const known = this.git(this.work, "branch", "--list", branch) !== "";
      this.git(this.work, "checkout", "-q", ...(known ? [branch] : ["-b", branch, "main"]));
    }
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(this.work, name)), { recursive: true });
      writeFileSync(join(this.work, name), text);
    }
    this.git(this.work, "add", "--all");
    this.git(this.work, "commit", "-q", "-m", `change ${branch}`);
    this.git(this.work, "push", "-q", "origin", branch);
    return this.git(this.work, "rev-parse", "HEAD");
  }

  openPr(files: Record<string, string>, title?: string): number {
    const number = this.prs.length + 1;
    this.commit(`pr/${number}`, files);
    this.addPr({ title: title ?? `Change ${number}`, body: "", head: `pr/${number}`, base: "main" });
    return number;
  }

  pr(number: number): FakePr {
    const found = this.prs.find((pr) => pr.number === number);
    if (!found) throw new Error(`no PR ${number}`);
    return found;
  }

  /** The crew's own pull request for a PR. */
  repairPrOf(number: number): FakePr | undefined {
    return this.prs.find(({ head }) => head === `nightshift/pr-${number}`);
  }

  sha(branch: string): string {
    return this.git(this.url, "rev-parse", `refs/heads/${branch}`);
  }

  branches(): string[] {
    return this.git(this.url, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
  }

  private addPr(pr: Pick<FakePr, "title" | "body" | "head" | "base"> & { draft?: boolean }): number {
    const number = this.prs.length + 1;
    this.prs.push({ draft: false, ...pr, number, labels: [], comments: [] });
    return number;
  }

  readonly gh: GhRunner = async (args, input) => {
    const command = args.join(" ");
    const body = (input ? JSON.parse(input) : {}) as Record<string, unknown>;
    if (/--method|label create/.test(command)) this.writes.push(command);
    const reply = this.answer(args, command, body);
    if (reply === undefined) throw new Error(`unexpected command: gh ${command}`);
    return JSON.stringify(reply);
  };

  private answer(args: string[], command: string, body: Record<string, unknown>): unknown {
    if (command.startsWith(`pr list --repo ${REPO} --state open --head`)) {
      return this.prs
        .filter(({ head }) => args.includes(head))
        .map(({ number }) => ({ number, isCrossRepository: false }));
    }
    if (command.startsWith(`pr list --repo ${REPO} --state open`)) {
      return this.prs.map(({ number, title, head, base }) => ({
        number,
        title,
        headRefName: head,
        headRefOid: this.sha(head),
        baseRefName: base,
        createdAt: "2026-12-01T00:00:00Z",
      }));
    }
    if (command.startsWith("label create ")) {
      this.labels.add(args[2]!);
      return "";
    }
    if (command === `api repos/${REPO}/commits/HEAD`) return { sha: this.sha("main") };

    const method = args[1] === "--method" ? args[2]! : "GET";
    const path = args.find((arg) => arg.startsWith("repos/"))?.replace(`repos/${REPO}/`, "") ?? "";
    return this.rest(`${method} ${path.replace(/\?.*/, "")}`, body);
  }

  private rest(request: string, body: Record<string, unknown>): unknown {
    if (request === "GET labels") return [[...this.labels].map((name) => ({ name }))];
    if (request === "POST pulls") {
      return { number: this.addPr(body as unknown as Parameters<FakeTarget["addPr"]>[0]) };
    }
    const pull = /^PATCH pulls\/(\d+)$/.exec(request);
    if (pull) return Object.assign(this.pr(Number(pull[1])), body);
    const edited = /^PATCH issues\/comments\/(\d+)$/.exec(request);
    if (edited) {
      const comments = this.prs.flatMap((pr) => pr.comments);
      return Object.assign(comments.find(({ id }) => id === Number(edited[1]))!, body);
    }

    const [, method, number, list, label] =
      /^(\w+) issues\/(\d+)\/(comments|labels)\/?(.*)$/.exec(request) ?? [];
    if (number === undefined) return undefined;
    const pr = this.pr(Number(number));
    if (method === "DELETE") {
      pr.labels = pr.labels.filter((name) => name !== decodeURIComponent(label!));
      return [];
    }
    if (list === "labels") {
      if (method === "POST") pr.labels.push(...(body.labels as string[]));
      return [pr.labels.map((name) => ({ name }))];
    }
    if (method === "POST") pr.comments.push({ id: this.nextComment++, body: String(body.body) });
    return method === "POST" ? {} : [pr.comments];
  }
}
