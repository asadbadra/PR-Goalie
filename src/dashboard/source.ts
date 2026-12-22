import { existsSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { isRecord, readIfExists } from "../scout/files.js";
import type { PrResult } from "../types.js";
import { type ChainCheck, checkChain } from "../log/chain.js";
import type { MergeAdvice } from "../night/merge-order.js";
import type { Receipt } from "../workflow/receipt.js";
import { completeLines, type LogEntry, parseLog } from "./parse-log.js";
import { checkSetup } from "./setup.js";
import { buildSnapshot, type NightFile, type QueueItem, type Snapshot } from "./snapshot.js";

export interface SourceOptions {
  /** The night's folder, or null when no night has run. */
  runDir: string | null;
  runsDir: string;
  stateRoot: string;
  hours: number;
  env: Record<string, string | undefined>;
  now?: () => number;
}

const MODE_SUFFIX = /^(.*)-(real|fake|off)$/;

/** The newest folder under `runsDir`, or null. Names sort by date, with a number after a second night. */
export async function newestRun(runsDir: string): Promise<string | null> {
  try {
    const entries = await readdir(runsDir, { withFileTypes: true });
    const names = entries.filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
    const newest = names.at(-1);
    return newest === undefined ? null : join(runsDir, newest);
  } catch {
    return null;
  }
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse((await readIfExists(file)) ?? "null");
  } catch {
    // Half written, or damaged: the page shows what it can.
    return null;
  }
}

/** The receipts in a folder. A night from before receipts has none, and a broken one is passed over. */
async function readReceipts(dir: string): Promise<Receipt[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /^pr-\d+\.json$/.test(name));
  } catch {
    return [];
  }
  const receipts: Receipt[] = [];
  for (const name of names) {
    const data = await readJson(join(dir, name));
    if (isRecord(data) && typeof data.pr === "number") receipts.push(data as unknown as Receipt);
  }
  return receipts;
}

/** The night's own state folder, found by the folder name saved in it. Nothing is created. */
async function findNight(stateRoot: string, folder: string) {
  let names: string[] = [];
  try {
    names = await readdir(join(stateRoot, "nights"));
  } catch {
    return null;
  }
  for (const name of names) {
    const dir = join(stateRoot, "nights", name);
    const data = await readJson(join(dir, "night.json"));
    if (isRecord(data) && data.folder === folder && typeof data.startedAt === "string") {
      const match = MODE_SUFFIX.exec(name);
      return {
        dir,
        night: data as unknown as NightFile,
        repo: match?.[1] ? decodeURIComponent(match[1]) : null,
        mode: match?.[2] ?? null,
      };
    }
  }
  return null;
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const limitOf = (env: SourceOptions["env"], name: string, fallback: number): number => {
  const value = Number(env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

/**
 * Reads the night's files and builds the snapshot. It only reads. The log is parsed again only when its
 * size or modified time has changed.
 */
export function createSource(options: SourceOptions): () => Promise<Snapshot> {
  const { runDir, env, now = Date.now } = options;
  let cached: { size: number; mtimeMs: number; entries: LogEntry[]; lines: string[]; logCheck?: ChainCheck } | undefined;

  async function readLog(): Promise<{ entries: LogEntry[]; lines: string[]; logCheck?: ChainCheck }> {
    if (runDir === null) return { entries: [], lines: [] };
    const file = join(runDir, "night-shift.log");
    try {
      const { size, mtimeMs } = await stat(file);
      if (cached?.size !== size || cached.mtimeMs !== mtimeMs) {
        const text = await readFile(file, "utf8");
        cached = {
          size, mtimeMs, entries: parseLog(text), lines: completeLines(text).slice(-50), logCheck: checkChain(text),
        };
      }
      return cached;
    } catch {
      return { entries: [], lines: [] };
    }
  }

  return async () => {
    const { entries, lines, logCheck } = await readLog();
    const folder = runDir === null ? null : basename(runDir);
    const found = folder === null ? null : await findNight(options.stateRoot, folder);
    const results = runDir === null ? null : await readJson(join(runDir, "results.json"));
    const queue = found === null ? null : await readJson(join(found.dir, "queue.json"));
    const report = runDir === null ? null : await stat(join(runDir, "report.md")).catch(() => null);

    const receipts = runDir === null ? [] : await readReceipts(join(runDir, "receipts"));
    const advice = runDir === null ? null : await readJson(join(runDir, "merge-order.json"));
    return buildSnapshot({
      receipts,
      ...(isRecord(advice) && Array.isArray(advice.order) && { mergeOrder: advice as unknown as MergeAdvice }),
      ...(logCheck && { logCheck }),
      now: now(),
      entries,
      lines,
      results: Array.isArray(results) ? (results as PrResult[]) : [],
      queue:
        isRecord(queue) && Array.isArray(queue.entries) ? (queue.entries as QueueItem[]) : null,
      night: found?.night ?? null,
      reportAt: report ? new Date(report.mtimeMs).toISOString() : null,
      repo: found?.repo ?? null,
      mode: found?.mode ?? null,
      folder,
      hours: options.hours,
      limits: {
        tirionHour: limitOf(env, "MAX_TIRION_RUNS_PER_HOUR", 4),
        tirionNight: limitOf(env, "MAX_TIRION_RUNS_PER_NIGHT", 20),
        modelCalls: limitOf(env, "MAX_MODEL_CALLS", 1500),
      },
      setup: checkSetup({ env, fileExists: isFile, runsExists: existsSync(options.runsDir) }),
    });
  };
}
