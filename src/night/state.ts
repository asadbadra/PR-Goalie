import { existsSync } from "node:fs";
import { join } from "node:path";
import { isRecord, readIfExists } from "../scout/files.js";
import { writeJsonAtomic } from "../state/atomic-file.js";

interface NightData {
  /** The night's folder under `runs/`: its date, with a number when that date already had a night. */
  folder: string;
  startedAt: string;
  finishedAt?: string;
  modelCalls: number;
  /** When each Tirion run started. */
  tirionRuns: string[];
  /** No Tirion run starts before this moment. */
  pausedUntil?: string;
}

export interface NightStateOptions {
  now: number;
  hours: number;
  runsDir: string;
}

const HOUR_MS = 60 * 60 * 1000;

/** What has to survive a restart, besides the queue. It is saved next to it. */
export class NightState {
  private saving: Promise<void> = Promise.resolve();

  private constructor(
    private readonly file: string,
    private readonly data: NightData,
    /** This continues a night that was interrupted. */
    readonly resumed: boolean,
    readonly deadline: number,
  ) {}

  /**
   * Reads the interrupted night, when there is one with time left, or prepares a new one. Nothing is
   * written before the first `save`.
   */
  static async load(file: string, { now, hours, runsDir }: NightStateOptions): Promise<NightState> {
    const text = await readIfExists(file);
    const saved = text === null ? undefined : parse(text, file);
    if (saved && saved.finishedAt === undefined) {
      const deadline = Date.parse(saved.startedAt) + hours * HOUR_MS;
      if (now < deadline) return new NightState(file, saved, true, deadline);
    }
    const startedAt = new Date(now).toISOString();
    const folder = freeFolder(runsDir, startedAt.slice(0, 10));
    const fresh: NightData = { folder, startedAt, modelCalls: 0, tirionRuns: [] };
    return new NightState(file, fresh, false, now + hours * HOUR_MS);
  }

  get folder(): string {
    return this.data.folder;
  }
  get startedAt(): string {
    return this.data.startedAt;
  }
  get modelCalls(): number {
    return this.data.modelCalls;
  }
  get tirionRuns(): number {
    return this.data.tirionRuns.length;
  }
  get pausedUntil(): number {
    return this.data.pausedUntil === undefined ? 0 : Date.parse(this.data.pausedUntil);
  }

  tirionRunsSince(moment: number): number {
    return this.data.tirionRuns.filter((startedAt) => Date.parse(startedAt) > moment).length;
  }

  /** When the hourly limit lets a run start: now when it does, else when the oldest run in the way is an hour old. */
  nextRunFreeAt(now: number, perHour: number, hourMs: number): number {
    const recent = this.data.tirionRuns
      .map((startedAt) => Date.parse(startedAt))
      .filter((at) => at > now - hourMs)
      .sort((a, b) => a - b);
    if (recent.length < perHour) return now;
    return recent[recent.length - perHour]! + hourMs;
  }

  /** Saves in turn: two writes of one file at the same time would get in each other's way. */
  save(): Promise<void> {
    this.saving = this.saving
      .catch(() => undefined)
      .then(() => writeJsonAtomic(this.file, this.data));
    return this.saving;
  }

  setModelCalls(calls: number): Promise<void> {
    this.data.modelCalls = calls;
    return this.save();
  }

  addTirionRun(now: number): Promise<void> {
    this.data.tirionRuns.push(new Date(now).toISOString());
    return this.save();
  }

  pauseUntil(moment: number | undefined): Promise<void> {
    if (moment === undefined) delete this.data.pausedUntil;
    else this.data.pausedUntil = new Date(moment).toISOString();
    return this.save();
  }

  finish(now: number): Promise<void> {
    this.data.finishedAt = new Date(now).toISOString();
    return this.save();
  }
}

/** A second night on one date gets its own folder, so the evidence of the two is never mixed. */
function freeFolder(runsDir: string, date: string): string {
  let folder = date;
  for (let count = 2; existsSync(join(runsDir, folder)); count++) folder = `${date}-${count}`;
  return folder;
}

function parse(text: string, file: string): NightData {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // Reported below, with the file's name.
  }
  if (
    !isRecord(data) ||
    typeof data.folder !== "string" ||
    typeof data.startedAt !== "string" ||
    typeof data.modelCalls !== "number" ||
    !Array.isArray(data.tirionRuns)
  ) {
    throw new Error(`${file} is not a valid night. Restore it, or delete it to start a new night.`);
  }
  return data as unknown as NightData;
}
