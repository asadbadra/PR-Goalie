import { readFile } from "node:fs/promises";
import { writeJsonAtomic } from "./atomic-file.js";

const STATUSES = ["pending", "in_progress", "done", "failed"] as const;
export type QueueStatus = (typeof STATUSES)[number];

/** One version of a PR: its own head commit, and the main commit it is checked against. */
export interface PrRef {
  pr: number;
  headSha: string;
  mainSha: string;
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

/** The PRs of the night, in order. Every change is on disk before its promise resolves. */
export class NightQueue {
  private constructor(
    private readonly file: string,
    private readonly items: QueueEntry[],
  ) {}

  /**
   * Reads the saved queue, or starts an empty one when there is none. A queue that cannot be read is
   * an error: starting over would redo finished work without anyone noticing.
   */
  static async load(file: string): Promise<NightQueue> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new NightQueue(file, []);
      throw error;
    }
    return new NightQueue(file, parseEntries(text, file));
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
   * Queues PRs. A PR that is done, waiting or under way for the same two commits is left alone. One
   * that failed, or whose code or main has moved, starts again as pending.
   */
  async add(refs: readonly PrRef[]): Promise<void> {
    for (const { pr, headSha, mainSha } of refs) {
      const fresh: QueueEntry = {
        pr,
        headSha,
        mainSha,
        status: "pending",
        attempts: 0,
        queuedAt: new Date().toISOString(),
      };
      const index = this.items.findIndex((entry) => entry.pr === pr);
      const known = this.items[index];
      if (!known) {
        this.items.push(fresh);
      } else if (
        known.status === "failed" ||
        known.headSha !== headSha ||
        known.mainSha !== mainSha
      ) {
        this.items[index] = fresh;
      }
    }
    await this.save();
  }

  /** What to work on now: the PR a kill interrupted, else the first one waiting. */
  next(): Readonly<QueueEntry> | undefined {
    return (
      this.items.find((entry) => entry.status === "in_progress") ??
      this.items.find((entry) => entry.status === "pending")
    );
  }

  async markStarted(pr: number): Promise<void> {
    const entry = this.find(pr);
    entry.status = "in_progress";
    entry.attempts += 1;
    entry.startedAt ??= new Date().toISOString();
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
