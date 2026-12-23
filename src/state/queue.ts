import { readFile } from "node:fs/promises";
import { writeJsonAtomic } from "./atomic-file.js";

const STATUSES = ["pending", "in_progress", "done", "failed"] as const;
export type QueueStatus = (typeof STATUSES)[number];

/** One version of a PR: its own head commit, and the main commit it is checked against. */
export interface PrRef {
  pr: number;
  headSha: string;
  mainSha: string;
  /** The PR's title as GitHub gave it, for the dashboard. Older queues have none. */
  title?: string;
}

export interface QueueEntry extends PrRef {
  status: QueueStatus;
  /** How many times work on this version has started, restarts after a kill included. */
  attempts: number;
  queuedAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** Why it failed. */
  error?: string;
}

export interface QueueOptions {
  /** How many times one version of a PR may be started before the queue gives up on it. Default 3. */
  maxAttempts?: number;
}

export interface AddOptions {
  /** Queue failed PRs again even when neither commit has moved. Default false. */
  retryFailed?: boolean;
}

/** The PRs of the night, in order. Every change is on disk before its promise resolves. */
export class NightQueue {
  private constructor(
    private readonly file: string,
    private readonly items: QueueEntry[],
    private readonly maxAttempts: number,
  ) {}

  /**
   * Reads the saved queue, or starts an empty one when there is none. A queue that cannot be read is
   * an error: starting over would redo finished work without anyone noticing.
   */
  static async load(file: string, { maxAttempts = 3 }: QueueOptions = {}): Promise<NightQueue> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return new NightQueue(file, [], maxAttempts);
      }
      throw error;
    }
    return new NightQueue(file, parseEntries(text, file), maxAttempts);
  }

  async save(): Promise<void> {
    await writeJsonAtomic(this.file, { entries: this.items });
  }

  get entries(): readonly Readonly<QueueEntry>[] {
    return this.items;
  }

  counts(): Record<QueueStatus, number> {
    const counts = { pending: 0, in_progress: 0, done: 0, failed: 0 };
    for (const { status } of this.items) counts[status] += 1;
    return counts;
  }

  /**
   * Queues PRs. A PR already known for the same two commits is left alone, whatever its status, unless
   * it failed and `retryFailed` is set. One whose code or main has moved starts again as pending.
   */
  async add(refs: readonly PrRef[], { retryFailed = false }: AddOptions = {}): Promise<void> {
    for (const { pr, headSha, mainSha, title } of refs) {
      const fresh: QueueEntry = {
        pr,
        headSha,
        mainSha,
        ...(title === undefined ? {} : { title }),
        status: "pending",
        attempts: 0,
        queuedAt: new Date().toISOString(),
      };
      const index = this.items.findIndex((entry) => entry.pr === pr);
      const known = this.items[index];
      if (!known) {
        this.items.push(fresh);
      } else if (
        (retryFailed && known.status === "failed") ||
        known.headSha !== headSha ||
        known.mainSha !== mainSha
      ) {
        this.items[index] = fresh;
      } else if (title !== undefined) {
        // A title can change without a new commit.
        known.title = title;
      }
    }
    await this.save();
  }

  /**
   * What to work on now: the PR a kill interrupted, else the first one waiting. A PR that has used up
   * its attempts is marked failed and passed over, so one that crashes the program cannot hold up the
   * night. Call it only between PRs: one still being worked on looks just like an interrupted one.
   */
  async next(): Promise<Readonly<QueueEntry> | undefined> {
    for (;;) {
      const entry =
        this.items.find((item) => item.status === "in_progress") ??
        this.items.find((item) => item.status === "pending");
      if (!entry || entry.attempts < this.maxAttempts) return entry;
      await this.markFailed(entry.pr, `gave up after ${entry.attempts} attempts`);
    }
  }

  async markStarted(pr: number): Promise<void> {
    const entry = this.find(pr);
    entry.status = "in_progress";
    entry.attempts += 1;
    entry.startedAt ??= new Date().toISOString();
    await this.save();
  }

  /**
   * Puts a PR at the back of the line to be worked on later. One that was under way gets its attempt
   * back, because waiting is not a failure; its saved steps are kept elsewhere.
   */
  async defer(pr: number): Promise<void> {
    const index = this.items.findIndex((item) => item.pr === pr);
    if (index < 0) throw new Error(`PR ${pr} is not in the queue.`);
    const [entry] = this.items.splice(index, 1);
    if (entry!.status === "in_progress") {
      entry!.status = "pending";
      entry!.attempts = Math.max(0, entry!.attempts - 1);
    }
    this.items.push(entry!);
    await this.save();
  }

  async markDone(pr: number): Promise<void> {
    const entry = this.find(pr);
    entry.status = "done";
    entry.finishedAt = new Date().toISOString();
    await this.save();
  }

  async markFailed(pr: number, error: string): Promise<void> {
    const entry = this.find(pr);
    entry.status = "failed";
    entry.finishedAt = new Date().toISOString();
    entry.error = error;
    await this.save();
  }

  private find(pr: number): QueueEntry {
    const entry = this.items.find((item) => item.pr === pr);
    if (!entry) throw new Error(`PR ${pr} is not in the queue.`);
    return entry;
  }
}

function parseEntries(text: string, file: string): QueueEntry[] {
  let entries: unknown;
  try {
    entries = (JSON.parse(text) as { entries?: unknown } | null)?.entries;
  } catch {
    // Reported below, with the file's name.
  }
  if (!Array.isArray(entries) || !entries.every(isEntry)) {
    throw new Error(`${file} is not a valid night queue. Restore it, or delete it to start over.`);
  }
  return entries;
}

function isEntry(value: unknown): value is QueueEntry {
  const entry = value as Partial<QueueEntry> | null;
  return (
    typeof entry?.pr === "number" &&
    typeof entry.headSha === "string" &&
    typeof entry.mainSha === "string" &&
    typeof entry.attempts === "number" &&
    STATUSES.some((status) => status === entry.status)
  );
}
