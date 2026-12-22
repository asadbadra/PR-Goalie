import type { PrResult } from "../types.js";
import { STEP_NAMES, type StepName } from "../workflow/steps.js";
import type { LogEntry } from "./parse-log.js";
import type { SetupItem } from "./setup.js";

export type NightStatus = "none" | "running" | "paused" | "finished" | "stopped" | "stale";
export type AgentState = "idle" | "working" | "waiting" | "blocked";
export type StepStatus = "done" | "skipped" | "failed" | "current" | "pending";

export interface QueueItem {
  pr: number;
  status: string;
  startedAt?: string;
}

/** What the night saves in night.json. */
export interface NightFile {
  startedAt: string;
  finishedAt?: string;
  modelCalls: number;
  tirionRuns: string[];
  pausedUntil?: string;
}

export interface SnapshotInput {
  now: number;
  entries: LogEntry[];
  /** The last lines of the log file, as written. */
  lines: string[];
  results: PrResult[];
  queue: QueueItem[] | null;
  night: NightFile | null;
  /** When report.md was written, if it exists. */
  reportAt: string | null;
  /** The target, as "owner/name". */
  repo: string | null;
  mode: string | null;
  /** The night's folder name, or null when no night has run. */
  folder: string | null;
  /** The night's length. It is not saved by the night, so it is a setting of the dashboard. */
  hours: number;
  /** Used when the log has not shown a limit yet. */
  limits: { tirionHour: number; tirionNight: number; modelCalls: number };
  setup: SetupItem[];
}

export interface PipelineStep {
  name: StepName;
  status: StepStatus;
  result: string | null;
  seconds: number | null;
}

export interface Meter {
  used: number;
  limit: number;
}

const STALE_MS = 3 * 60_000;
const HOUR_MS = 3_600_000;
const MAX_HANDOFFS = 20;
const MAX_BLOCKED = 50;
const LOG_TAIL = 50;
const SKIPPED = new Set(["skipped", "not-needed"]);
const FAILED = new Set([
  "fail", "failed", "timeout", "unresolved", "gave-up", "rejected", "not-repaired", "not-analysed",
]);
const MODEL_NOTE = /^budget: (\d+) of (\d+) model calls/;
const TIRION_FAILED = new Set(["failed", "timed_out", "connection_lost", "cancelled"]);

const numberOf = (text: string | undefined): number | null => {
  const value = Number(text);
  return text === undefined || text === "" || !Number.isFinite(value) ? null : value;
};
const link = (repo: string | null, pr: number): string | null =>
  repo === null ? null : `https://github.com/${repo}/pull/${pr}`;
const last = <T>(items: T[], matches: (item: T) => boolean): T | undefined =>
  items.findLast(matches);
const iso = (ms: number): string => new Date(ms).toISOString();

/** The events of one pull request since its latest sync, so that an earlier version does not show. */
function segmentOf(entries: LogEntry[], pr: number): LogEntry[] {
  const own = entries.filter((entry) => entry.pr === pr);
  const start = own.map(({ step }) => step).lastIndexOf("sync");
  return start < 0 ? own : own.slice(start);
}

function stepStatusOf(result: string | undefined): StepStatus {
  if (result !== undefined && SKIPPED.has(result)) return "skipped";
  if (result !== undefined && FAILED.has(result)) return "failed";
  return "done";
}

function pipelineOf(segment: LogEntry[], isActive: boolean): PipelineStep[] {
  let hasCurrent = false;
  return STEP_NAMES.map((name): PipelineStep => {
    const event = last(segment, ({ step }) => step === name);
    if (event) {
      const result = event.fields.result;
      return {
        name,
        status: stepStatusOf(result),
        result: result ?? null,
        seconds: numberOf(event.fields.duration_sec),
      };
    }
    const isCurrent = isActive && !hasCurrent;
    hasCurrent ||= isCurrent;
    return { name, status: isCurrent ? "current" : "pending", result: null, seconds: null };
  });
}

function lastPausedUntil(entries: LogEntry[]): number | null {
  const event = last(entries, ({ step }) => step === "repairs-paused" || step === "repairs-resumed");
  const until = event?.step === "repairs-paused" ? Date.parse(event.fields.until ?? "") : NaN;
  return Number.isNaN(until) ? null : until;
}

function statusOf(input: SnapshotInput, lastBeatMs: number | null): NightStatus {
  const { entries, night, now } = input;
  if (input.folder === null) return "none";
  const final = entries.at(-1);
  if (night?.finishedAt !== undefined || entries.some(({ kind }) => kind === "finished")) {
    return "finished";
  }
  if (final?.kind === "note" && (final.fields.note ?? "").startsWith("stopped by ")) return "stopped";
  if (lastBeatMs === null || now - lastBeatMs > STALE_MS) return "stale";
  const until = night?.pausedUntil === undefined ? lastPausedUntil(entries) : Date.parse(night.pausedUntil);
  return until !== null && until > now ? "paused" : "running";
}

const BANNERS: Partial<Record<NightStatus, string>> = {
  stale: "No heartbeat for over 3 minutes. The night may have been killed: start it again to carry on.",
  stopped: "The night was stopped. Run the same command again to carry on.",
  finished: "The night is over.",
};

export interface AgentCard {
  id: "diagnoser" | "fixer" | "reviewer" | "reporter";
  name: string;
  state: AgentState;
  pr: number | null;
  /** Why it is blocked. */
  reason: string | null;
  lastAction: string | null;
}

export interface Snapshot {
  generatedAt: string;
  message: string | null;
  night: {
    status: NightStatus;
    folder: string | null;
    repo: string | null;
    mode: string | null;
    startedAt: string | null;
    deadline: string | null;
    timeLeftSec: number | null;
    lastHeartbeatAgeSec: number | null;
    banner: string | null;
    pausedUntil: string | null;
    resumed: { pr: number | null; step: string | null } | null;
  };
  counts: Record<
    "queued" | "inProgress" | "ready" | "repaired" | "needsHuman" | "outdated" | "failed",
    number
  >;
  current: {
    pr: number;
    title: string | null;
    step: StepName | null;
    stepSeconds: number | null;
    steps: PipelineStep[];
    link: string | null;
  } | null;
  agents: AgentCard[];
  handoffs: {
    seq: number;
    from: string;
    to: string;
    pr: number;
    reason: string;
    overruled: string | null;
    time: string;
  }[];
  blocked: { kind: string; pr: number | null; time: string; reason: string; active: boolean; until: string | null }[];
  needsHuman: { pr: number; reason: string; link: string | null }[];
  pulls: {
    pr: number;
    verdict: PrResult["verdict"] | null;
    state: string;
    reason: string;
    minutes: number | null;
    link: string | null;
  }[];
  lessons: {
    stored: { pr: number; text: string; time: string }[];
    used: { pr: number; fromPr: number | null; text: string; time: string }[];
  };
  budgets: { tirionHour: Meter; tirionNight: Meter; modelCalls: Meter };
  setup: SetupItem[];
  logTail: string[];
}

/** Everything the page shows, worked out from the night's files. Pure: it reads and writes nothing. */
export function buildSnapshot(input: SnapshotInput): Snapshot {
  const { now, entries, results, repo, night } = input;
  const heartbeat = last(entries, ({ kind }) => kind === "heartbeat");
  const lastBeatMs = heartbeat?.ms ?? entries.at(-1)?.ms ?? null;
  const status = statusOf(input, lastBeatMs);
  const startedMs = Date.parse(night?.startedAt ?? entries[0]?.time ?? "");
  const deadlineMs = Number.isNaN(startedMs) ? null : startedMs + input.hours * HOUR_MS;
  const pausedUntil = night?.pausedUntil === undefined ? lastPausedUntil(entries) : Date.parse(night.pausedUntil);
  const isPaused = status === "paused";

  const current = currentOf(input, status);
  const resumedEvent = last(entries, ({ kind }) => kind === "resumed");
  const resumed = resumedEvent
    ? {
        pr: numberOf(resumedEvent.fields.resuming_pr),
        step: resumedEvent.fields.resuming_step ?? null,
      }
    : null;

  return {
    generatedAt: iso(now),
    message: status === "none" ? "No night has run yet." : null,
    night: {
      status,
      folder: input.folder,
      repo,
      mode: input.mode,
      startedAt: Number.isNaN(startedMs) ? null : iso(startedMs),
      deadline: deadlineMs === null ? null : iso(deadlineMs),
      timeLeftSec:
        deadlineMs === null || status === "finished" ? null : Math.max(0, Math.round((deadlineMs - now) / 1000)),
      lastHeartbeatAgeSec: lastBeatMs === null ? null : Math.max(0, Math.round((now - lastBeatMs) / 1000)),
      banner: isPaused
        ? `Repairs are paused until ${iso(pausedUntil ?? now)}: Tirion's limit was reached or it is signed out.`
        : (BANNERS[status] ?? null),
      pausedUntil: isPaused && pausedUntil !== null ? iso(pausedUntil) : null,
      resumed,
    },
    counts: countsOf(input),
    current,
    agents: agentsOf(input, status, current?.pr ?? null, current?.step ?? null, pausedUntil),
    handoffs: handoffsOf(entries),
    blocked: blockedOf(input, pausedUntil),
    needsHuman: results
      .filter(({ verdict }) => verdict === "needs-human")
      .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))
      .map(({ pr, reason }) => ({ pr, reason, link: link(repo, pr) })),
    pulls: pullsOf(input),
    lessons: lessonsOf(entries),
    budgets: budgetsOf(input),
    setup: input.setup,
    logTail: input.lines.slice(-LOG_TAIL),
  };
}

function countsOf({ results, queue, entries }: SnapshotInput): Snapshot["counts"] {
  const verdicts = (name: PrResult["verdict"]) => results.filter(({ verdict }) => verdict === name).length;
  const beat = last(entries, ({ kind }) => kind === "heartbeat");
  const fromQueue = (name: string) =>
    queue === null
      ? (numberOf(beat?.fields[name]) ?? 0)
      : queue.filter(({ status }) => status === name).length;
  return {
    queued: fromQueue("pending"),
    inProgress: fromQueue("in_progress"),
    ready: verdicts("ready"),
    repaired: verdicts("repaired"),
    needsHuman: verdicts("needs-human"),
    outdated: verdicts("outdated"),
    failed: fromQueue("failed"),
  };
}

function currentOf(input: SnapshotInput, status: NightStatus): Snapshot["current"] {
  const { entries, queue, now, repo } = input;
  if (status === "finished" || status === "none") return null;
  let pr = queue?.find((item) => item.status === "in_progress")?.pr;
  if (pr === undefined && queue === null) {
    // Without a queue, the latest pull request that has no verdict or failure yet.
    const candidate = last(entries, (entry) => entry.pr !== undefined && entry.step !== "failed")?.pr;
    const settled = entries.some(
      ({ pr: other, step }) => other === candidate && (step === "verdict" || step === "failed"),
    );
    pr = settled ? undefined : candidate;
  }
  if (pr === undefined) return null;

  const segment = segmentOf(entries, pr);
  const steps = pipelineOf(segment, true);
  const step = steps.find(({ status: stepStatus }) => stepStatus === "current")?.name ?? null;
  const since = segment.at(-1)?.ms ?? Date.parse(queue?.find((item) => item.pr === pr)?.startedAt ?? "");
  return {
    pr,
    title: null,
    step,
    stepSeconds: Number.isNaN(since) ? null : Math.max(0, Math.round((now - since) / 1000)),
    steps,
    link: link(repo, pr),
  };
}

function handoffsOf(entries: LogEntry[]): Snapshot["handoffs"] {
  return entries
    .filter(({ step }) => step === "handoff")
    .slice(-MAX_HANDOFFS)
    .reverse()
    .map(({ seq, time, pr, fields }) => ({
      seq,
      from: fields.from ?? "",
      to: fields.to ?? "",
      pr: pr ?? 0,
      reason: fields.reason ?? "",
      overruled: fields.overruled ?? null,
      time,
    }));
}

function blockedOf(input: SnapshotInput, pausedUntil: number | null): Snapshot["blocked"] {
  const { entries, now, mode } = input;
  const items: (Snapshot["blocked"][number] & { ms: number })[] = [];
  const lastPause = last(entries, ({ step }) => step === "repairs-paused" || step === "repairs-resumed");
  for (const entry of entries) {
    const { step, pr, time, ms, fields } = entry;
    const base = { pr: pr ?? null, time, ms, until: null, active: false };
    if (step === "repairs-paused") {
      const until = Date.parse(fields.until ?? "");
      items.push({
        ...base,
        kind: "tirion-paused",
        reason: "Tirion's usage limit was reached or it is signed out: repairs are paused.",
        until: Number.isNaN(until) ? null : iso(until),
        active: entry === lastPause && pausedUntil !== null && pausedUntil > now,
      });
    } else if (step === "tirion" && fields.result === "not-started") {
      const reason = fields.reason ?? "";
      if (reason.includes("budget used")) items.push({ ...base, kind: "budget-used", reason: "Repair budget used." });
    } else if (step === "tirion" && TIRION_FAILED.has(fields.result ?? "") && mode !== "fake") {
      items.push({
        ...base,
        kind: "tirion-failed",
        reason: `Tirion run ${fields.result}: ${fields.summary ?? "no summary"}`,
      });
    } else if (step === "handoff" && fields.from === "reviewer") {
      items.push({ ...base, kind: "reviewer-veto", reason: fields.reason ?? "The Reviewer did not approve the repair." });
    }
  }
  return items
    .sort((a, b) => b.ms - a.ms)
    .slice(0, MAX_BLOCKED)
    .map(({ kind, pr, time, reason, active, until }) => ({ kind, pr, time, reason, active, until }));
}

function pullsOf({ results, queue, repo }: SnapshotInput): Snapshot["pulls"] {
  const finished = new Map(results.map((result) => [result.pr, result]));
  const rows: Snapshot["pulls"] = results.map((result) => {
    const taken = (Date.parse(result.finishedAt) - Date.parse(result.startedAt)) / 60_000;
    return {
      pr: result.pr,
      verdict: result.verdict,
      state: "done",
      reason: result.reason,
      minutes: Number.isFinite(taken) ? Math.max(0, Math.round(taken)) : null,
      link: link(repo, result.pr),
    };
  });
  for (const { pr, status } of queue ?? []) {
    if (!finished.has(pr)) {
      rows.push({ pr, verdict: null, state: status, reason: "", minutes: null, link: link(repo, pr) });
    }
  }
  return rows.sort((a, b) => a.pr - b.pr);
}

function lessonsOf(entries: LogEntry[]): Snapshot["lessons"] {
  return {
    stored: entries
      .filter(({ step }) => step === "lesson-stored")
      .map(({ pr, time, fields }) => ({ pr: pr ?? 0, text: fields.lesson ?? "", time })),
    used: entries
      .filter(({ step }) => step === "lesson-used")
      .map(({ pr, time, fields }) => ({
        pr: pr ?? 0,
        fromPr: numberOf(fields.from_pr),
        text: fields.lesson ?? "",
        time,
      })),
  };
}

function budgetsOf({ entries, night, now, limits }: SnapshotInput): Snapshot["budgets"] {
  const budget = last(entries, ({ step }) => step === "budget");
  const model = last(entries, ({ kind, fields }) => kind === "note" && MODEL_NOTE.test(fields.note ?? ""));
  const modelMatch = MODEL_NOTE.exec(model?.fields.note ?? "");
  const runs = night?.tirionRuns.map((at) => Date.parse(at)) ?? [];
  return {
    tirionHour: {
      used: night ? runs.filter((at) => at > now - HOUR_MS).length : (numberOf(budget?.fields.last_hour) ?? 0),
      limit: numberOf(budget?.fields.hour_limit) ?? limits.tirionHour,
    },
    tirionNight: {
      used: night ? runs.length : (numberOf(budget?.fields.tirion_runs) ?? 0),
      limit: numberOf(budget?.fields.limit) ?? limits.tirionNight,
    },
    modelCalls: {
      used: night?.modelCalls ?? Number(modelMatch?.[1] ?? 0),
      limit: Number(modelMatch?.[2] ?? limits.modelCalls),
    },
  };
}

function agentsOf(
  input: SnapshotInput,
  status: NightStatus,
  pr: number | null,
  step: StepName | null,
  pausedUntil: number | null,
): AgentCard[] {
  const { entries, reportAt, now } = input;
  const segment = pr === null ? [] : segmentOf(entries, pr);
  const isLive = status === "running" || status === "paused";
  const inRepair = isLive && step === "repair";
  const handoffFrom = (from: string, among = entries) => last(among, (e) => e.step === "handoff" && e.fields.from === from);
  const diagnosed = handoffFrom("diagnoser", segment);
  const lastTirion = last(entries, ({ step: name }) => name === "tirion");
  const budgetBlocked =
    lastTirion?.fields.result === "not-started" && (lastTirion.fields.reason ?? "").includes("budget used");
  const paused = status === "paused";

  const onPr = (entry: LogEntry | undefined) => (entry?.pr === undefined ? "" : `PR ${entry.pr}`);
  const diagnoserLast = handoffFrom("diagnoser");
  const reviewerHandoff = handoffFrom("reviewer");
  const approved = last(entries, ({ step: name, fields }) => name === "repair" && fields.approved === "true");
  const reviewerLast = [reviewerHandoff, approved].filter((e): e is LogEntry => e !== undefined).sort((a, b) => b.seq - a.seq)[0];

  const fixerState: AgentState = paused || (budgetBlocked && isLive)
    ? "blocked"
    : inRepair && diagnosed?.fields.to === "fixer" ? "working" : inRepair ? "waiting" : "idle";

  return [
    {
      id: "diagnoser",
      name: "Diagnoser",
      state: inRepair && diagnosed === undefined ? "working" : "idle",
      pr: inRepair && diagnosed === undefined ? pr : null,
      reason: null,
      lastAction: diagnoserLast
        ? `Diagnosed ${onPr(diagnoserLast)}: ${diagnoserLast.fields.reason ?? ""}${diagnoserLast.fields.overruled ? ` (${diagnoserLast.fields.overruled})` : ""}`
        : null,
    },
    {
      id: "fixer",
      name: "Fixer (Tirion)",
      state: fixerState,
      pr: fixerState === "idle" ? null : pr,
      reason: paused
        ? `Repairs resume at ${iso(pausedUntil ?? now)}`
        : budgetBlocked && isLive ? "Repair budget used" : null,
      lastAction: lastTirion
        ? lastTirion.fields.result === "not-started"
          ? `Tirion did not start on ${onPr(lastTirion)}: ${lastTirion.fields.reason ?? ""}`
          : `Tirion on ${onPr(lastTirion)} ${lastTirion.fields.result ?? ""}: ${lastTirion.fields.summary ?? ""}`
        : null,
    },
    {
      id: "reviewer",
      name: "Reviewer",
      state: fixerState === "working" ? "waiting" : "idle",
      pr: fixerState === "working" ? pr : null,
      reason: null,
      lastAction: reviewerLast
        ? reviewerLast.step === "repair"
          ? `Approved the repair of ${onPr(reviewerLast)}`
          : reviewerLast.fields.to === "fixer"
            ? `Sent ${onPr(reviewerLast)} back to the Fixer: ${reviewerLast.fields.reason ?? ""}`
            : `Handed ${onPr(reviewerLast)} to a human: ${reviewerLast.fields.reason ?? ""}`
        : null,
    },
    {
      id: "reporter",
      name: "Reporter",
      state: "idle",
      pr: null,
      reason: null,
      lastAction: reportAt ? `Wrote the report at ${reportAt}` : null,
    },
  ];
}
