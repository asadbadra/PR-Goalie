import { readFile, stat } from "node:fs/promises";
import { gitFiles, tryGit } from "../../tools/git.js";
import type { Redact } from "../../tools/redact.js";
import type { CheckResult } from "../../types.js";
import type { Lesson } from "../lessons.js";
import { checkPath, Refused, resolveInside, WITHOUT_SECRETS } from "./paths.js";

export interface InvestigationOptions {
  /** The pull request's checkout, on the commit that was checked. */
  checkout: string;
  /** What the pull request is compared with, such as `refs/remotes/origin/main`. */
  base: string;
  head: string;
  redact: Redact;
  /** The checks that may be run again. */
  failing: string[];
  /** Runs one check again and leaves the checkout as it was. */
  rerun: (name: string) => Promise<CheckResult>;
  /** How long the two reruns may take together. */
  rerunLimitMs: number;
  lessons: Lesson[];
}

export const MAX_TOOL_CALLS = 12;
const MAX_RERUNS = 2;
const MAX_RESULT_CHARS = 4_000;
const MAX_LINES = 200;
const MAX_LINE_CHARS = 500;
const MAX_MATCHES = 50;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const CUT = "\n[the rest was cut]";

const RERUN_WORDS: Record<CheckResult["status"], string> = {
  pass: "passed this time",
  fail: "failed again",
  timeout: "ran out of time",
};

interface Finding {
  text: string;
  /** What was looked at, for the evidence. */
  note: string;
}

/**
 * What the Diagnoser can look at for one pull request. It enforces the limits, and it writes down the
 * evidence from the calls that were really made. Nothing here writes to the repository or uses the network.
 */
export class Investigation {
  private readonly notes: string[] = [];
  private readonly reran = new Set<string>();
  private calls = 0;
  private isOver = false;
  private running: Promise<unknown> = Promise.resolve();
  private recalled = false;

  constructor(private readonly options: InvestigationOptions) {}

  get evidence(): string[] {
    return [...this.notes];
  }
  get lessonsRecalled(): boolean {
    return this.recalled;
  }
  get rerunLimitMs(): number {
    return this.options.rerunLimitMs;
  }

  /** Ends the investigation, and waits for a check that is still running in the checkout. */
  async finish(): Promise<void> {
    this.isOver = true;
    await this.running;
  }

  readFile(path: string, fromLine = 1, toLine = fromLine + MAX_LINES - 1): Promise<string> {
    return this.look(`read ${path}`, async () => {
      const file = await resolveInside(this.options.checkout, path);
      const info = await stat(file);
      if (!info.isFile()) throw new Refused("that is not a file");
      if (info.size > MAX_FILE_BYTES) throw new Refused("the file is too large");
      const text = this.options.redact(await readFile(file, "utf8"));
      const lines = text.replace(/\n$/, "").split("\n");
      if (fromLine < 1 || toLine < fromLine) throw new Refused("those lines do not exist");
      if (fromLine > lines.length) throw new Refused(`the file has only ${lines.length} lines`);

      const last = Math.min(toLine, fromLine + MAX_LINES - 1, lines.length);
      const shown: string[] = [];
      let size = 0;
      for (let number = fromLine; number <= last; number++) {
        const line = `${number}: ${lines[number - 1]!.slice(0, MAX_LINE_CHARS)}`;
        size += line.length + 1;
        // The evidence must name only lines the model has really seen.
        if (size > MAX_RESULT_CHARS - CUT.length) break;
        shown.push(line);
      }
      const end = fromLine + shown.length - 1;
      return {
        text: shown.join("\n") + (end < lines.length ? CUT : ""),
        note: `read ${path} ${fromLine}-${end}`,
      };
    });
  }

  searchCode(text: string): Promise<string> {
    const label = `searched for "${text}"`;
    return this.look(label, async () => {
      if (text.trim() === "" || text.length > 200 || /[\0\n]/.test(text)) {
        throw new Refused("search for one short line of text");
      }
      const { code, stdout, stderr } = await tryGit(this.options.checkout, [
        "grep", "-n", "-I", "-F", "--no-color", "-m", String(MAX_MATCHES), "-e", text,
        "--", ".", ...WITHOUT_SECRETS,
      ]);
      // Exit code 1 means that nothing was found.
      if (code > 1) throw new Error(stderr.trim());
      const lines = stdout.split("\n").filter((line) => line !== "");
      const shown = lines.slice(0, MAX_MATCHES).map((line) => line.slice(0, MAX_LINE_CHARS));
      const count = lines.length > MAX_MATCHES ? `more than ${MAX_MATCHES}` : String(lines.length);
      return { text: shown.join("\n") || "No matches.", note: `${label}: ${count} matches` };
    });
  }

  listFiles(folder: string): Promise<string> {
    const isRoot = ["", ".", "./"].includes(folder.trim());
    const label = `listed ${isRoot ? "the root folder" : folder}`;
    return this.look(label, async () => {
      if (!isRoot) checkPath(folder);
      const files = await gitFiles(this.options.checkout, [
        "ls-files", "-z", "--", ...(isRoot ? [] : [`:(literal)${folder}`]),
      ]);
      return { text: files.join("\n") || "No tracked files there.", note: label };
    });
  }

  showDiff(path?: string): Promise<string> {
    const label = path === undefined ? "looked at the list of changed files" : `looked at the diff of ${path}`;
    return this.look(label, async () => {
      if (path !== undefined) checkPath(path);
      const { base, head, checkout } = this.options;
      const { code, stdout, stderr } = await tryGit(checkout, [
        "diff", "--no-ext-diff", "--no-textconv", "--no-color",
        ...(path === undefined ? ["--name-status"] : []),
        `${base}...${head}`, "--",
        // The path can be a folder, so files that may hold secrets are left out here as well.
        ...(path === undefined ? [] : [`:(literal)${path}`, ...WITHOUT_SECRETS]),
      ]);
      if (code !== 0) throw new Error(stderr.trim());
      return { text: stdout || "The pull request does not change that.", note: label };
    });
  }

  rerunCheck(name: string): Promise<string> {
    return this.look(`re-ran ${name}`, async () => {
      if (!this.options.failing.includes(name)) throw new Refused("that is not a failing check");
      if (this.reran.has(name)) throw new Refused("that check was already run again");
      if (this.reran.size >= MAX_RERUNS) throw new Refused(`only ${MAX_RERUNS} checks can be run again`);
      this.reran.add(name);
      const { status, outputTail } = await this.options.rerun(name);
      // The end of the output says why, so that is the part to keep.
      const output = this.options.redact(outputTail).slice(-(MAX_RESULT_CHARS - 100));
      return {
        text: `${status}\nEnd of the output:\n${output}`,
        note: `re-ran ${name}: ${RERUN_WORDS[status]}`,
      };
    });
  }

  recallLessons(): Promise<string> {
    return this.look("recalled lessons", async () => {
      const { lessons } = this.options;
      this.recalled = true;
      const text = lessons.map(({ pr, text: lesson }) => `From pull request ${pr}: ${lesson}`);
      return {
        text: text.join("\n") || "No earlier lesson matches.",
        note: `recalled ${lessons.length} earlier lessons`,
      };
    });
  }

  /** Runs one tool call within the limits. A refusal is an answer, so the model can go on. */
  private async look(label: string, work: () => Promise<Finding>): Promise<string> {
    if (this.isOver) return "The investigation is over.";
    this.calls += 1;
    if (this.calls > MAX_TOOL_CALLS) return "No tool calls are left. Decide with what you have.";
    const running = work();
    this.running = running.catch(() => undefined);
    try {
      const { text, note } = await running;
      this.addNote(note);
      const clean = this.options.redact(text);
      return clean.length > MAX_RESULT_CHARS
        ? clean.slice(0, MAX_RESULT_CHARS - CUT.length) + CUT
        : clean;
    } catch (error) {
      const isRefusal = error instanceof Refused;
      this.addNote(`${label}: ${isRefusal ? "refused" : "did not work"}`);
      return isRefusal ? `Refused: ${error.message}.` : "That did not work.";
    }
  }

  /** Paths and searches are the model's text, so they are kept short and on one line. */
  private addNote(note: string): void {
    this.notes.push(this.options.redact(note.replace(/\s+/g, " ")).slice(0, 200));
  }
}
