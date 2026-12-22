import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chainOf, checkChain } from "./chain.js";

const RUNS_DIR = "runs";
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const SECRET_NAME = /token|secret|key|password/i;

/** Fields set to undefined are left out of the line. */
export type LogFields = Record<string, string | number | boolean | undefined>;
export type Counts = Record<string, number>;

export interface RunLog {
  readonly path: string;
  /** One step of one pull request. */
  event(fields: LogFields & { pr: number }): void;
  /** A line that belongs to no pull request. */
  note(message: string): void;
  /** The first line of a run. */
  started(run: { queued: number }): void;
  /** The first line after a restart. `resuming` is the interrupted step, if there was one. */
  resumed(run: { skipped: number; resuming?: { pr: number; step: string } }): void;
  /** The last line of a run. */
  finished(counts: Counts): void;
  /** Logs the counts on an interval, and returns a function that stops it. */
  startHeartbeat(getCounts: () => Counts, intervalMs?: number): () => void;
}

/** Where Omega should write its own trace for the night `date`; set it as OMEGA_TRACE_FILE. */
export const traceFilePath = (date: string, dir = RUNS_DIR): string =>
  join(dir, date, "trace.json");

export interface RunLogOptions {
  /** Times in UTC, written with the offset +00:00. Default: the local time and its offset. */
  utc?: boolean;
}

/** Opens the log of the night `date` (YYYY-MM-DD), continuing the file if it exists. */
export function openRunLog(
  date: string,
  dir = RUNS_DIR,
  { utc = false }: RunLogOptions = {},
): RunLog {
  const folder = join(dir, date);
  const path = join(folder, "night-shift.log");
  mkdirSync(folder, { recursive: true });
  endPartialLine(path);
  // A restart carries the chain on from the last complete line.
  let previous = checkChain(readFileSync(path, "utf8")).last;

  // Synchronous and flushed, so a kill loses at most the line being written.
  const write = (text: string): void => {
    const line = `${timestamp(new Date(), utc)} ${text}`;
    const chain = chainOf(previous, line);
    appendFileSync(path, `${line} chain=${chain}\n`, { flush: true });
    previous = chain;
  };

  return {
    path,
    event: (fields) => write(formatFields(fields)),
    note: (message) => write(formatFields({ note: message })),
    started: ({ queued }) => write(`started ${formatFields({ queued })}`),
    resumed: ({ skipped, resuming }) =>
      write(
        `resumed ${formatFields({
          skipped,
          resuming_pr: resuming?.pr,
          resuming_step: resuming?.step,
        })}`,
      ),
    finished: (counts) => write(`finished ${formatFields(counts)}`),
    startHeartbeat: (getCounts, intervalMs = FIVE_MINUTES_MS) => {
      const timer = setInterval(() => write(`heartbeat ${formatFields(getCounts())}`), intervalMs);
      // Must not keep the process alive once the run has ended.
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}

// A kill can leave half a line behind. Ending it keeps the next line separate.
function endPartialLine(path: string): void {
  const existing = readFileSync(path, { encoding: "utf8", flag: "a+" });
  if (existing !== "" && !existing.endsWith("\n")) appendFileSync(path, "\n", { flush: true });
}

function formatFields(fields: LogFields): string {
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => {
      const shown = SECRET_NAME.test(name) ? "***" : formatValue(String(value));
      return `${formatName(name)}=${shown}`;
    })
    .join(" ");
}

// Names can come from a repository's own check names, such as "unit tests".
function formatName(name: string): string {
  return name.replace(/[\s="]+/g, "_");
}

function formatValue(value: string): string {
  const line = value.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, " ");
  return line === "" || /[\s"=]/.test(line) ? JSON.stringify(line) : line;
}

/** ISO 8601 with the offset, such as 2026-12-21T23:14:07+05:30. */
function timestamp(date: Date, utc: boolean): string {
  const offsetMin = utc ? 0 : -date.getTimezoneOffset();
  const local = new Date(date.getTime() + offsetMin * 60_000).toISOString().slice(0, 19);
  const hours = pad(Math.trunc(Math.abs(offsetMin) / 60));
  const minutes = pad(Math.abs(offsetMin) % 60);
  return `${local}${offsetMin < 0 ? "-" : "+"}${hours}:${minutes}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
