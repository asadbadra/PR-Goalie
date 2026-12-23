import type { CheckResult, PrResult } from "../types.js";
import { STEP_NAMES, type StepName } from "../workflow/steps.js";
import { beeName, HIVE, hiveName, TRAIL } from "./hive.js";
import { type ChainCheck, describeChain } from "../log/chain.js";
import { describeMergeOrder, type MergeAdvice } from "../night/merge-order.js";
import type { Receipt } from "../workflow/receipt.js";
import type { LogEntry } from "./parse-log.js";
import type { SetupItem } from "./setup.js";

/** `watching`: the night is alive, every pull request has a verdict, and it waits for new commits. */
export type NightStatus = "none" | "running" | "watching" | "paused" | "finished" | "stopped" | "stale";
export type AgentState = "idle" | "working" | "waiting" | "blocked";
export type StepStatus = "done" | "skipped" | "failed" | "current" | "pending";

export interface QueueItem {
  pr: number;
  status: string;
  startedAt?: string;
  title?: string;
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
  /** The receipts of the night. Older nights have none. */
  receipts?: Receipt[];
  /** The merge-order advice, once the queue is done. */
  mergeOrder?: MergeAdvice;
  /** Whether the log's chain is whole. Absent when there is no log. */
  logCheck?: ChainCheck;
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
  const until = event?.step === "repairs-paused" ? Date.parse(event.fields.until ?? "") : Number.NaN;
  return Number.isNaN(until) ? null : until;
}

function statusOf(input: SnapshotInput, lastBeatMs: number | null): NightStatus {
  const { entries, night, now, queue } = input;
  if (input.folder === null) return "none";
  const final = entries.at(-1);
  if (night?.finishedAt !== undefined || entries.some(({ kind }) => kind === "finished")) {
    return "finished";
  }
  if (final?.kind === "note" && (final.fields.note ?? "").startsWith("stopped by ")) return "stopped";
  if (lastBeatMs === null || now - lastBeatMs > STALE_MS) return "stale";
  const until = night?.pausedUntil === undefined ? lastPausedUntil(entries) : Date.parse(night.pausedUntil);
  if (until !== null && until > now) return "paused";
  // Nothing in hand and nothing queued: every pull request has its verdict.
  const isIdle = queue !== null && queue.every(({ status }) => status !== "pending" && status !== "in_progress");
  return isIdle ? "watching" : "running";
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
  hive: Hive;
}

export type CellState = "ready" | "repaired" | "human" | "outdated" | "now" | "wait";
export type RoomState = "Working" | "Waiting" | "Resting" | "Blocked";

export interface Cell {
  pr: number;
  state: CellState;
  /** Never colour alone: every state has its mark. */
  mark: string;
  label: string;
  link: string | null;
}

export interface TrailStep {
  name: string;
  status: StepStatus;
  mark: string;
}

export interface CellDetail {
  pr: number;
  title: string | null;
  link: string | null;
  state: CellState;
  /** One line under the title. */
  summary: string;
  steps: TrailStep[];
  /** The last handoff, as "Nurse → Builder: …". */
  message: string | null;
  /** The receipt of the verdict, as label and value, when there is one. */
  receipt: { rows: [string, string][] } | null;
  /** The checks as they last ran, without a passing install. */
  checks: { name: string; status: CheckResult["status"]; note: string | null }[];
}

export interface Room {
  id: "entrance" | "scout" | "diagnoser" | "fixer" | "reviewer";
  room: string;
  bee: string;
  role: string;
  state: RoomState;
  text: string;
  /** Only the Entrance: how many cells are waiting. */
  count: number | null;
}

export interface AsideGroup {
  kind: string;
  label: string;
  /** One line on what it means and what to do. */
  hint: string;
  prs: { pr: number; link: string | null }[];
}

export type StatusTone = "ok" | "warn" | "bad" | "done" | "idle";
export type BeeId = "scout" | "nurse" | "builder" | "guard" | "dancer";

export interface Bee {
  id: BeeId;
  /** The bee's name, such as "Nurse". */
  name: string;
  /** The real role, such as "Diagnoser". */
  role: string;
  state: RoomState;
  /** Its last action, in one sentence. */
  text: string;
}

export interface Kpi {
  key: "merge" | "action" | "active" | "queued";
  label: string;
  value: number;
  hint: string;
  /** The comb filter a click on the card sets, or null for none. */
  filter: CellState | null;
}

export interface ReportView {
  /** `gold` once the night is over and report.md is written. */
  button: { label: string; tone: "off" | "plain" | "gold"; enabled: boolean; title: string };
  /** The night is over. Before that the view is a preview, marked "so far". */
  final: boolean;
  /** The raw report.md, once it is written. */
  link: string | null;
  headline: { date: string | null; repo: string | null; reviewed: number; ready: number; needYou: number };
  ready: { prs: { pr: number; link: string | null; repaired: boolean }[]; mergeOrder: { summary: string; groups: string[] } | null };
  repaired: { pr: number; link: string | null; fixed: string }[];
  /** Only the reasons that hold a pull request. */
  needsYou: AsideGroup[];
  lessons: { pr: number; text: string; usedBy: number[] }[];
  numbers: { label: string; value: string }[];
}

export interface Hive {
  /** The pill in the app bar: one word, a tone for its colour, and what it means. */
  status: { word: string; tone: StatusTone; detail: string | null };
  /** The hero row. `lead` is shown in bold before `sub`. */
  hero: { eyebrow: string; title: string; lead: string | null; sub: string };
  /** Queue progress, such as "68 of 90 done". Null before there is a queue. */
  progress: { done: number; total: number; percent: number; text: string } | null;
  kpis: Kpi[];
  /** The five bees on the curve, in order. The Queen is in `queen`. */
  bees: Bee[];
  /** The pill that flies between two bees, carrying the pull request in hand. Null when nothing is in hand. */
  flight: { pr: number; from: BeeId; to: BeeId } | null;
  /** The latest handoff of the night, for the bar under the stage. */
  handoff: { pr: number; from: string; to: string; reason: string } | null;
  /** The last 20 events as sentences, newest first. */
  activity: { time: string; who: string; text: string }[];
  cells: Cell[];
  legend: { state: CellState; mark: string; label: string; count: number }[];
  details: CellDetail[];
  /** The cell the page shows when none is clicked. */
  inHand: number | null;
  queen: { name: string; state: string; text: string };
  rooms: Room[];
  dancer: { name: string; text: string; reportDue: string | null; reportLink: string | null };
  aside: AsideGroup[];
  memory: { pr: number; text: string; usedBy: number[] }[];
  /** Shown once the night has finished. */
  mergeOrder: { summary: string; groups: string[]; order: number[] } | null;
  /** The morning report view, and the button that opens it. */
  report: ReportView;
  health: {
    chips: { ok: boolean; text: string; help: string | null }[];
    meters: { label: string; used: number; limit: number; text: string }[];
  };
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

  const snapshot: Omit<Snapshot, "hive"> = {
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
  return { ...snapshot, hive: hiveOf(input, snapshot) };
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

/** The title the queue saved for a pull request, or null for an older queue that has none. */
function titleOf(queue: QueueItem[] | null, pr: number): string | null {
  const title = queue?.find((item) => item.pr === pr)?.title;
  return typeof title === "string" && title.trim() !== "" ? title : null;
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
    title: titleOf(queue, pr),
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
  const isLive = status === "running" || status === "watching" || status === "paused";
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
        ? `Repairs resume at ${stamp(pausedUntil ?? now)}`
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
      lastAction: reportAt ? `Wrote the report at ${stamp(Date.parse(reportAt))}` : null,
    },
  ];
}

// The hive: what the page draws, worked out here so that the page decides nothing.

const MARKS: Record<CellState, string> = {
  ready: "✓", repaired: "+", human: "!", outdated: "○", now: "●", wait: "–",
};
const LEGEND: Record<CellState, string> = {
  ready: "Ready", repaired: "Repaired", human: "Needs you", outdated: "Outdated", now: "In progress", wait: "Queued",
};
const TRAIL_MARKS: Partial<Record<StepStatus, string>> = { done: "✓", failed: "!", current: "●", skipped: "–" };
const SCOUT_STEPS = new Set<string>(["sync", "check", "publish", "sonar", "republish", "resonar"]);
const STEP_WORDS: Record<StepName, string> = {
  sync: "Fetch", check: "Check", publish: "Publish", sonar: "Gate",
  repair: "Repair", republish: "Recheck", resonar: "Recheck", verdict: "Verdict",
};
const ROOM_STATES: Record<AgentState, RoomState> = {
  idle: "Resting", working: "Working", waiting: "Waiting", blocked: "Blocked",
};
const STATUS: Record<NightStatus, { word: string; tone: StatusTone }> = {
  none: { word: "No night yet", tone: "idle" },
  running: { word: "Working", tone: "ok" },
  watching: { word: "Watching", tone: "ok" },
  paused: { word: "Paused", tone: "warn" },
  stale: { word: "No sign of life", tone: "bad" },
  stopped: { word: "Stopped", tone: "warn" },
  finished: { word: "Finished", tone: "done" },
};

interface AsideReason {
  kind: string;
  label: string;
  /** A few words for the KPI card, such as "10 conflicts". */
  short: string;
  hint: string;
  matches: RegExp;
  always: boolean;
}

/** Why a pull request was set aside, tested in this order. The first that matches decides. */
const ASIDE: AsideReason[] = [
  { kind: "conflicts", label: "Unresolved merge conflicts", short: "conflicts", hint: "The Builder could not resolve them against main.", matches: /conflicts with main are unresolved/, always: true },
  { kind: "guard-rule", label: "Refused by a Guard rule", short: "Guard rule", hint: "The repair weakened a check, so plain rules turned it down.", matches: /the Guard's rule refused/, always: true },
  { kind: "guard-reviewer", label: "Refused by the Reviewer", short: "Reviewer veto", hint: "The Guard's Reviewer did not approve the repair.", matches: /Reviewer vetoed/, always: true },
  { kind: "budget", label: "Repair budget used", short: "budget used", hint: "No Builder run was left for these tonight.", matches: /repair budget used/, always: true },
  { kind: "builder", label: "Builder run failed", short: "Builder failed", hint: "The repair gave up, or Tirion could not run.", matches: /repair gave up|Tirion's account|tirion is not on PATH|repairs are paused|repairs are switched off|the repair (changed|deleted|removed)/, always: true },
  { kind: "gate", label: "Quality gate", short: "quality gate", hint: "SonarQube's gate failed, or its result never came.", matches: /SonarQube/, always: true },
  { kind: "other", label: "Other reasons", short: "other", hint: "Look at the pull request's comment for the reason.", matches: /./, always: false },
];
const BUDGET_FIRST = /^repair budget used/;
/** The order the reasons are shown in, which is not the order they are tested in. */
const ASIDE_SHOWN = ["conflicts", "gate", "guard-rule", "guard-reviewer", "budget", "builder", "other"];

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/**
 * A time of day, and a date with a time, as markers. The server does not know the reader's time zone,
 * so the page swaps each marker for the browser's local time.
 */
const clock = (ms: number) => `[[time:${iso(ms)}]]`;
const stamp = (ms: number) => `[[datetime:${iso(ms)}]]`;

export function durationText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.floor(s / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function hiveOf(input: SnapshotInput, snapshot: Omit<Snapshot, "hive">): Hive {
  const { repo, results, queue, entries } = input;
  const { current, night } = snapshot;
  const byPr = new Map(results.map((result) => [result.pr, result]));
  const order = (queue ?? []).map(({ pr }) => pr);
  for (const { pr } of results) if (!order.includes(pr)) order.push(pr);
  if (current && !order.includes(current.pr)) order.push(current.pr);

  const cells = order.map((pr) => cellOf(pr, byPr.get(pr), current, repo));
  const details = order.map((pr) => detailOf(input, cells.find((cell) => cell.pr === pr)!, byPr.get(pr), current));
  const count = (state: CellState) => cells.filter((cell) => cell.state === state).length;
  const legend = (["ready", "repaired", "human", "outdated", "now", "wait"] as const)
    .filter((state) => state !== "outdated" || count(state) > 0)
    .map((state) => ({ state, mark: MARKS[state], label: LEGEND[state], count: count(state) }));
  const rooms = roomsOf(snapshot, entries);
  const dancer = dancerOf(input, snapshot);
  const bees = beesOf(rooms, dancer.text);
  const aside = asideOf(results, repo);
  const memory = memoryOf(snapshot);
  const mergeOrder =
    (night.status === "finished" || night.status === "watching") && input.mergeOrder
      ? { ...describeMergeOrder(input.mergeOrder), order: input.mergeOrder.order }
      : null;

  return {
    status: statusWordOf(snapshot, entries),
    hero: heroOf(snapshot, cells, bees, pauseReasonOf(entries)),
    progress: progressOf(snapshot, cells),
    kpis: kpisOf(cells, aside, bees, queue, current),
    bees,
    flight: flightOf(entries, current),
    handoff: handoffOf(snapshot),
    activity: activityOf(entries),
    cells,
    legend,
    details,
    inHand: current?.pr ?? null,
    queen: queenOf(snapshot, entries, queue),
    rooms,
    dancer,
    aside,
    memory,
    mergeOrder,
    report: reportOf(input, snapshot, { cells, aside, memory, mergeOrder }),
    health: healthOf(input, snapshot),
  };
}

function cellOf(
  pr: number,
  result: PrResult | undefined,
  current: Snapshot["current"],
  repo: string | null,
): Cell {
  let state: CellState = "wait";
  let text = "waiting at the entrance";
  if (result?.verdict === "ready") [state, text] = ["ready", "ready: honey, nothing blocks it"];
  else if (result?.verdict === "repaired") [state, text] = ["repaired", "mended by the colony"];
  else if (result?.verdict === "outdated") [state, text] = ["outdated", "outdated: its changes are already in main"];
  else if (result) [state, text] = ["human", `set aside for you: ${result.reason}`];
  else if (pr === current?.pr) {
    state = "now";
    text = current.step ? `in hand, at the ${STEP_WORDS[current.step]} step` : "in hand";
  }
  return { pr, state, mark: MARKS[state], label: `Pull request #${pr} is ${text}`, link: link(repo, pr) };
}

function trailOf(steps: PipelineStep[]): TrailStep[] {
  return TRAIL.map(({ name, steps: names }, index) => {
    const statuses = steps.filter((step) => (names as readonly string[]).includes(step.name)).map((step) => step.status);
    let status: StepStatus = "pending";
    if (statuses.includes("failed")) status = "failed";
    else if (statuses.includes("current")) status = "current";
    else if (statuses.includes("done")) status = "done";
    else if (statuses.length > 0 && statuses.every((one) => one === "skipped")) status = "skipped";
    return { name, status, mark: TRAIL_MARKS[status] ?? String(index + 1) };
  });
}

function detailOf(
  input: SnapshotInput,
  cell: Cell,
  result: PrResult | undefined,
  current: Snapshot["current"],
): CellDetail {
  const segment = segmentOf(input.entries, cell.pr);
  const isNow = cell.pr === current?.pr;
  const handoff = last(segment, ({ step }) => step === "handoff");
  let summary = "Waiting at the entrance.";
  if (result) summary = result.reason;
  else if (isNow && current.step) {
    const since = current.stepSeconds === null ? "" : ` · ${durationText(current.stepSeconds)}`;
    summary = `At the ${STEP_WORDS[current.step]} step${since}`;
  }
  return {
    pr: cell.pr,
    title: titleOf(input.queue, cell.pr),
    link: cell.link,
    state: cell.state,
    summary,
    steps: trailOf(pipelineOf(segment, isNow)),
    message: handoff
      ? `${beeName(handoff.fields.from ?? "")} → ${beeName(handoff.fields.to ?? "")}: ${handoff.fields.reason ?? ""}` +
        (handoff.fields.overruled ? ` (${handoff.fields.overruled})` : "")
      : null,
    receipt: receiptOf(input.receipts?.find((one) => one.pr === cell.pr)),
    checks: checksOf(segment, result),
  };
}

const CHECK_STATES = new Set(["pass", "fail", "timeout"]);

/** The checks of a cell: from its result when it has one, else from the log of its latest version. */
function checksOf(segment: LogEntry[], result: PrResult | undefined): CellDetail["checks"] {
  const flakyNote = (failed: number, runs: number) => `flaky, failed ${failed} of ${runs}`;
  if (result && result.checks.length > 0) {
    return result.checks
      .filter(({ name, status }) => name !== "install" || status !== "pass")
      .map(({ name, status, flaky }) => ({ name, status, note: flaky ? flakyNote(flaky.failed, flaky.runs) : null }));
  }
  const check = last(segment, ({ step }) => step === "check");
  if (!check) return [];
  const flaky = new Map(
    segment
      .filter(({ step }) => step === "flaky")
      .map(({ fields }) => [fields.check ?? "", /failed (\d+) of (\d+)/.exec(fields.result ?? "")] as const),
  );
  return Object.entries(check.fields)
    .filter(([name, value]) => CHECK_STATES.has(value) && !["pr", "step", "result"].includes(name))
    .filter(([name, value]) => name !== "install" || value !== "pass")
    .map(([name, value]) => {
      const counts = flaky.get(name);
      return {
        name,
        status: value as CheckResult["status"],
        note: counts ? flakyNote(Number(counts[1]), Number(counts[2])) : null,
      };
    });
}

const sha = (text: string | null | undefined) => (text ? text.slice(0, 12) : "none");

/** The rows of a receipt that the page shows. Fields an older receipt does not have are left out. */
export function receiptOf(receipt: Receipt | undefined): CellDetail["receipt"] {
  if (!receipt) return null;
  const { commits, sonar } = receipt;
  const rows: [string, string][] = [
    ["Commits", `head ${sha(commits?.head)}, synced ${sha(commits?.synced)}, repaired ${sha(commits?.repaired)}`],
    ["Checks", (receipt.checks ?? []).map(({ name, status, exitCode }) => `${name} ${status} (exit ${exitCode ?? "none"})`).join(", ") || "none run"],
  ];
  if (receipt.flaky?.length) rows.push(["Flaky", receipt.flaky.join("; ")]);
  if (sonar) rows.push(["SonarQube", `${sonar.status}${sonar.analysedCommit ? ` on ${sha(sonar.analysedCommit)}` : ""}`]);
  if (receipt.diagnosis) rows.push(["Nurse", `${receipt.diagnosis.cause}: ${receipt.diagnosis.summary}`]);
  if (receipt.repair) {
    const { status, attempts, files, linesAdded, linesRemoved } = receipt.repair;
    rows.push(["Builder", `${status} after ${plural(attempts, "attempt", "attempts")}, ${plural(files, "file", "files")}, +${linesAdded} -${linesRemoved}`]);
  }
  if (receipt.guard?.length) {
    const broken = receipt.guard.filter(({ passed }) => !passed).map(({ rule }) => rule);
    rows.push(["Guard's rules", broken.length === 0 ? "every rule passed" : `refused: ${broken.join("; ")}`]);
  }
  if (receipt.review) rows.push(["Guard's Reviewer", `${receipt.review.approve ? "approved" : "did not approve"}: ${receipt.review.reason}`]);
  rows.push(["Lessons used", String(receipt.lessonsUsed ?? 0)], ["Time", `${receipt.startedAt} to ${receipt.finishedAt}`]);
  return { rows };
}

const PAUSE_REASON = "Tirion's usage limit was reached or it is signed out";

/** Why repairs wait: the hourly limit says so in the log; otherwise it is Tirion's account. */
function pauseReasonOf(entries: LogEntry[]): string {
  const event = last(entries, ({ step }) => step === "repairs-paused");
  return event?.fields.reason === "hourly repair limit"
    ? "the hourly limit on Tirion runs was reached"
    : PAUSE_REASON;
}

function statusWordOf({ night }: Omit<Snapshot, "hive">, entries: LogEntry[]): Hive["status"] {
  const { word, tone } = STATUS[night.status];
  const minutes = Math.floor((night.lastHeartbeatAgeSec ?? 0) / 60);
  const detail = {
    none: "No night has run in this folder yet.",
    running: null,
    watching: "Every pull request has a verdict. Waiting for new commits.",
    paused: `Until ${night.pausedUntil ? clock(Date.parse(night.pausedUntil)) : "later"}: ${pauseReasonOf(entries)}.`,
    stale: `No heartbeat for ${minutes} minutes.`,
    stopped: "Stopped by a signal. The same command carries on.",
    finished: null,
  }[night.status];
  return { word: night.status === "paused" && night.pausedUntil ? `Paused until ${clock(Date.parse(night.pausedUntil))}` : word, tone, detail };
}

const ACTION: Partial<Record<BeeId, string>> = {
  scout: "is checking", nurse: "is diagnosing", builder: "is repairing", guard: "is reviewing",
};

function heroOf(snapshot: Omit<Snapshot, "hive">, cells: Cell[], bees: Bee[], reason: string): Hive["hero"] {
  const { night, current } = snapshot;
  const eyebrow = night.folder === null
    ? "PR Goalie"
    : `Nightly review run · ${night.folder}${night.mode && night.mode !== "real" ? ` · Tirion ${night.mode}, a dry run` : ""}`;
  if (night.status === "none") {
    return { eyebrow, title: "No night yet", lead: null, sub: "Start a night from this folder, and this page fills in by itself." };
  }
  const count = (state: CellState) => cells.filter((cell) => cell.state === state).length;
  const human = count("human");
  const done = count("ready") + count("repaired") + human + count("outdated");
  const title = cells.length === 0 ? "No pull requests yet" : `${done} of ${cells.length} PRs processed`;
  const decision = human === 0 ? "nothing needs your decision" : `${plural(human, "needs", "need")} your decision`;
  const minutes = Math.floor((night.lastHeartbeatAgeSec ?? 0) / 60);
  const working = bees.find(({ state }) => state === "Working");
  switch (night.status) {
    case "paused":
      return { eyebrow, title, lead: "Repairs paused", sub: `until ${night.pausedUntil ? clock(Date.parse(night.pausedUntil)) : "later"}: ${reason} · ${decision}.` };
    case "watching":
      return { eyebrow, title, lead: "Watching", sub: `every pull request has a verdict, waiting for new commits · ${decision}.` };
    case "stale":
      return { eyebrow, title, lead: "No sign of life", sub: `for ${minutes} minutes: the night may have stopped. Start it again to carry on · ${decision}.` };
    case "stopped":
      return { eyebrow, title, lead: "Stopped", sub: `run the same command again to carry on · ${decision}.` };
    case "finished":
      return { eyebrow, title, lead: "The night is over", sub: `${decision}.` };
    default:
      return working && current
        ? { eyebrow, title, lead: working.name, sub: `${ACTION[working.id] ?? "is handling"} PR #${current.pr} · ${decision}.` }
        : { eyebrow, title, lead: null, sub: `Between pull requests · ${decision}.` };
  }
}

/** How far the queue is: pull requests with a verdict out of all, with no mention of the night's length. */
function progressOf({ night }: Omit<Snapshot, "hive">, cells: Cell[]): Hive["progress"] {
  if (night.status === "none" || cells.length === 0) return null;
  const done = cells.filter(({ state }) => state !== "now" && state !== "wait").length;
  const percent = Math.round((done / cells.length) * 1000) / 10;
  const allDone = done === cells.length;
  let text = `${done} of ${cells.length} done`;
  if (allDone) text = night.status === "watching" ? "All done · watching for changes" : "All done";
  return { done, total: cells.length, percent, text };
}

function kpisOf(
  cells: Cell[],
  aside: AsideGroup[],
  bees: Bee[],
  queue: QueueItem[] | null,
  current: Snapshot["current"],
): Kpi[] {
  const count = (state: CellState) => cells.filter((cell) => cell.state === state).length;
  // Every group that is not empty, so that the numbers add up to the card's.
  const reasons = aside
    .filter(({ prs }) => prs.length > 0)
    .sort((a, b) => b.prs.length - a.prs.length)
    .map(({ kind, prs }) => `${prs.length} ${ASIDE.find((reason) => reason.kind === kind)!.short}`);
  const working = bees.find(({ state }) => state === "Working");
  const next = queue?.find(({ status }) => status === "pending")?.pr;
  return [
    { key: "merge", label: "Ready to merge", value: count("ready") + count("repaired"), hint: `${count("ready")} passed · ${count("repaired")} repaired`, filter: null },
    { key: "action", label: "Needs attention", value: count("human"), hint: reasons.join(" · ") || "Nothing needs you", filter: "human" },
    { key: "active", label: "In progress", value: count("now"), hint: current ? `${working?.name ?? "Queen"} · PR #${current.pr}` : "Idle between PRs", filter: "now" },
    { key: "queued", label: "Queued", value: count("wait"), hint: next === undefined ? "The queue is empty" : `Next: PR #${next}`, filter: "wait" },
  ];
}

const BEE_OF: Record<string, BeeId> = {
  scout: "scout", diagnoser: "nurse", fixer: "builder", reviewer: "guard", reporter: "dancer", human: "dancer",
};

function beesOf(rooms: Room[], dancerText: string): Bee[] {
  const bees: Bee[] = rooms
    .filter((room) => room.id !== "entrance")
    .map(({ id, bee, role, state, text }) => ({ id: BEE_OF[id]!, name: bee, role, state, text }));
  bees.push({ id: "dancer", name: HIVE.reporter.bee, role: HIVE.reporter.role, state: "Resting", text: dancerText });
  return bees;
}

/** Along the latest handoff of the pull request in hand; before any, from the Scout to the Nurse. */
function flightOf(entries: LogEntry[], current: Snapshot["current"]): Hive["flight"] {
  if (!current) return null;
  const handoff = last(segmentOf(entries, current.pr), ({ step }) => step === "handoff");
  const from = BEE_OF[handoff?.fields.from ?? ""];
  const to = BEE_OF[handoff?.fields.to ?? ""];
  return from && to ? { pr: current.pr, from, to } : { pr: current.pr, from: "scout", to: "nurse" };
}

function handoffOf({ handoffs }: Omit<Snapshot, "hive">): Hive["handoff"] {
  const latest = handoffs[0];
  if (!latest) return null;
  const reason = latest.overruled ? `${latest.reason} (${latest.overruled})` : latest.reason;
  return { pr: latest.pr, from: beeName(latest.from), to: beeName(latest.to), reason };
}

const MAX_ACTIVITY = 20;

/** One event of the log as a sentence, or null for one that is not worth a line. */
function sentenceOf({ kind, step, pr, fields }: LogEntry): { who: string; text: string } | null {
  const queen = HIVE.queen.bee;
  if (kind === "started") return { who: queen, text: `Started the night with ${fields.queued ?? 0} pull requests queued.` };
  if (kind === "resumed") {
    const at = fields.resuming_pr ? ` at #${fields.resuming_pr} (${fields.resuming_step ?? "start"})` : "";
    return { who: queen, text: `Took up the night again after a restart${at}.` };
  }
  if (kind === "finished") return { who: queen, text: "Finished the night." };
  if (kind !== "event") return null;
  switch (step) {
    case "check":
      return { who: HIVE.scout.bee, text: `Checked #${pr}: ${fields.result ?? "done"}.` };
    case "handoff": {
      const to = fields.to === "human" ? "you" : `the ${beeName(fields.to ?? "")}`;
      const overruled = fields.overruled ? ` (${fields.overruled})` : "";
      return { who: beeName(fields.from ?? ""), text: `Handed #${pr} to ${to}: ${fields.reason ?? ""}${overruled}` };
    }
    case "guard":
      return fields.result === "refused"
        ? { who: HIVE.reviewer.bee, text: `Refused the repair of #${pr}: ${fields.rule ?? "a hard rule"}.` }
        : { who: HIVE.reviewer.bee, text: `Let the repair of #${pr} through every hard rule.` };
    case "flaky":
      return { who: HIVE.scout.bee, text: `Found ${fields.check ?? "a check"} flaky on #${pr}: ${fields.result ?? ""}.` };
    case "tirion":
      return fields.result === "not-started"
        ? { who: HIVE.fixer.bee, text: `Could not start on #${pr}: ${fields.reason ?? ""}.` }
        : { who: HIVE.fixer.bee, text: `Tirion on #${pr} ${fields.result ?? ""}: ${fields.summary ?? ""}` };
    case "repairs-paused":
      return { who: queen, text: `Paused repairs until ${fields.until ? clock(Date.parse(fields.until)) : "later"}${fields.reason ? `: ${fields.reason}` : ""}.` };
    case "repairs-resumed":
      return { who: queen, text: "Started repairs again." };
    case "lesson-stored":
      return { who: "Hive memory", text: `Learned from #${pr}: ${fields.lesson ?? ""}` };
    case "verdict":
      return { who: queen, text: `Gave #${pr} its verdict: ${fields.result ?? ""}.` };
    case "failed":
      return { who: queen, text: `Could not process #${pr}: ${fields.reason ?? ""}` };
    default:
      return null;
  }
}

function activityOf(entries: LogEntry[]): Hive["activity"] {
  const lines: Hive["activity"] = [];
  for (let index = entries.length - 1; index >= 0 && lines.length < MAX_ACTIVITY; index--) {
    const entry = entries[index]!;
    const sentence = sentenceOf(entry);
    if (sentence) lines.push({ time: entry.time, ...sentence });
  }
  return lines;
}

function queenOf(
  snapshot: Omit<Snapshot, "hive">,
  entries: LogEntry[],
  queue: QueueItem[] | null,
): Hive["queen"] {
  const states: Record<NightStatus, string> = {
    none: "Resting", running: "Leading", watching: "Watching", paused: "Waiting", stale: "Silent", stopped: "Resting", finished: "Resting",
  };
  const latest = last(entries, ({ step }) => step === "handoff" || step === "verdict");
  let text = "Nothing has happened yet.";
  if (latest?.step === "verdict") text = `Gave #${latest.pr} its verdict: ${latest.fields.result ?? ""}.`;
  else if (latest) {
    const { from, to } = latest.fields;
    if (to === "human") text = `Set #${latest.pr} aside for you.`;
    else text = `Sent #${latest.pr} ${from === "reviewer" ? "back " : ""}to the ${beeName(to ?? "")}.`;
  }
  const next = queue?.find(({ status }) => status === "pending")?.pr;
  if (next !== undefined && snapshot.night.status !== "finished") text += ` Next in line: #${next}.`;
  if (snapshot.night.status === "watching") text += " Every pull request has its verdict: watching for new commits.";
  return { name: hiveName("queen"), state: states[snapshot.night.status], text };
}

function roomsOf(snapshot: Omit<Snapshot, "hive">, entries: LogEntry[]): Room[] {
  const { current, night, counts, agents } = snapshot;
  const isLive = night.status === "running" || night.status === "watching" || night.status === "paused";
  const since = current?.stepSeconds === null || current === null ? "" : ` · ${durationText(current.stepSeconds)}`;
  const room = (id: Exclude<Room["id"], "entrance">, state: RoomState, text: string): Room => {
    const { bee, role, room: name } = HIVE[id];
    return { id, room: name, bee, role, state, text, count: null };
  };

  const scoutWorking = isLive && current?.step !== null && current !== null && SCOUT_STEPS.has(current.step);
  const scouted = last(entries, ({ step }) => step !== undefined && SCOUT_STEPS.has(step));
  let scoutText = "Nothing brought in yet.";
  if (scoutWorking) scoutText = `On #${current.pr}: the ${STEP_WORDS[current.step!]} step${since}`;
  else if (scouted?.pr !== undefined) {
    const segment = segmentOf(entries, scouted.pr);
    const result = (step: string) => last(segment, (entry) => entry.step === step)?.fields.result;
    const parts = [
      result("sync") && `fetch ${result("sync")}`,
      result("check") && `checks ${result("check")}`,
      result("sonar") && `gate ${result("sonar")}`,
    ].filter(Boolean);
    scoutText = `Brought in #${scouted.pr}${parts.length > 0 ? `: ${parts.join(", ")}` : ""}.`;
  }

  const agent = (id: AgentCard["id"]) => agents.find((card) => card.id === id)!;
  const agentRoom = (id: "diagnoser" | "fixer" | "reviewer", doing: string) => {
    const card = agent(id);
    let text = card.lastAction ?? "Nothing yet.";
    if (card.state === "blocked") text = card.reason ?? text;
    else if (card.state !== "idle" && card.pr !== null) text = `${doing} #${card.pr}${card.state === "working" ? since : ""}`;
    return room(id, ROOM_STATES[card.state], text);
  };

  return [
    {
      id: "entrance",
      room: "Entrance",
      bee: "",
      role: "waiting for their turn",
      state: counts.queued > 0 ? "Waiting" : "Resting",
      text: `${plural(counts.queued, "pull request", "pull requests")} queued`,
      count: counts.queued,
    },
    room("scout", scoutWorking ? "Working" : "Resting", scoutText),
    agentRoom("diagnoser", "Diagnosing"),
    agentRoom("fixer", "Repairing"),
    agentRoom("reviewer", "Waiting for the repair of"),
  ];
}

function dancerOf(input: SnapshotInput, snapshot: Omit<Snapshot, "hive">): Hive["dancer"] {
  const { deadline } = snapshot.night;
  let text = "Writes the morning report when the night ends.";
  if (input.reportAt) text = `Wrote the report at ${clock(Date.parse(input.reportAt))}.`;
  else if (deadline) text = "Writes the morning report as soon as every pull request has a verdict.";
  return {
    name: hiveName("reporter"),
    text,
    reportDue: deadline,
    reportLink: input.reportAt ? "/report.md" : null,
  };
}

function asideOf(results: PrResult[], repo: string | null): AsideGroup[] {
  const groups = ASIDE.map(({ kind, label, hint }) => ({ kind, label, hint, prs: [] as AsideGroup["prs"] }));
  for (const { pr, verdict, reason } of results) {
    if (verdict !== "needs-human") continue;
    // A reason that starts with the budget is about the budget, whatever else it mentions.
    const index = BUDGET_FIRST.test(reason)
      ? ASIDE.findIndex(({ kind }) => kind === "budget")
      : ASIDE.findIndex(({ matches }) => matches.test(reason));
    groups[index]!.prs.push({ pr, link: link(repo, pr) });
  }
  return groups
    .filter((group, index) => ASIDE[index]!.always || group.prs.length > 0)
    .sort((a, b) => ASIDE_SHOWN.indexOf(a.kind) - ASIDE_SHOWN.indexOf(b.kind));
}

function memoryOf({ lessons }: Omit<Snapshot, "hive">): Hive["memory"] {
  const usedBy = (pr: number) => lessons.used.filter(({ fromPr }) => fromPr === pr).map((use) => use.pr);
  const memory = lessons.stored.map(({ pr, text }) => ({ pr, text, usedBy: usedBy(pr) }));
  for (const use of lessons.used) {
    // A lesson from an earlier night was not stored tonight, but it is still hive memory.
    if (use.fromPr !== null && !memory.some(({ pr }) => pr === use.fromPr)) {
      memory.push({ pr: use.fromPr, text: use.text, usedBy: usedBy(use.fromPr) });
    }
  }
  return memory;
}

function healthOf(input: SnapshotInput, snapshot: Omit<Snapshot, "hive">): Hive["health"] {
  const { night, budgets } = snapshot;
  const missing = snapshot.setup.filter(({ status }) => status === "missing");
  const chips: Hive["health"]["chips"] =
    missing.length === 0
      ? [{ ok: true, text: "Setup complete", help: null }]
      : missing.map(({ label, help }) => ({ ok: false, text: `${label}: missing`, help }));
  const { logCheck } = input;
  if (logCheck && logCheck.lines > 0) {
    const text = logCheck.intact ? "Log intact" : `Log ${describeChain(logCheck)}`;
    const help = logCheck.firstBad === null ? null : "Someone or something changed the log. Check it with npm run verify-log.";
    chips.push({ ok: logCheck.intact || (!logCheck.chained && logCheck.firstBad === null), text, help });
  }
  const flaky = input.entries.filter(({ step }) => step === "flaky");
  if (flaky.length > 0) {
    const which = flaky.map(({ pr, fields }) => `#${pr} ${fields.check ?? ""} (${fields.result ?? ""})`);
    chips.push({ ok: true, text: `Flaky checks counted as passing: ${which.join(", ")}`, help: null });
  }
  const restarts = input.entries.filter(({ kind }) => kind === "resumed");
  if (restarts.length === 0) chips.push({ ok: true, text: "No restarts", help: null });
  else {
    const where = night.resumed?.pr == null ? "" : `, last at #${night.resumed.pr} (${night.resumed.step ?? "start"})`;
    chips.push({ ok: true, text: `Restarted ${plural(restarts.length, "time", "times")}${where}, nothing lost`, help: null });
  }

  const started = night.startedAt ? Date.parse(night.startedAt) : null;
  const ended = input.night?.finishedAt ? Date.parse(input.night.finishedAt) : input.now;
  const usedMin = started === null ? 0 : Math.max(0, Math.round((ended - started) / 60_000));
  const limitMin = Math.round(input.hours * 60);
  const meter = (label: string, { used, limit }: Meter) => ({ label, used, limit, text: `${used} of ${limit}` });
  return {
    chips,
    meters: [
      meter("Builder runs", budgets.tirionNight),
      meter("Model calls", budgets.modelCalls),
      { label: "Time used", used: usedMin, limit: limitMin, text: durationText(usedMin * 60) },
    ],
  };
}

/** Notes the night writes when it runs with less than everything: a dry run, no model, a fallback. */
const FALLBACK_NOTE = /^(FALLBACK: |DRY RUN |The agents ran without a model)/;

function reportButtonOf(input: SnapshotInput, { night }: Omit<Snapshot, "hive">): ReportView["button"] {
  const label = "Morning report";
  if (night.status === "none") return { label, tone: "off", enabled: false, title: "No night has run yet." };
  // Ready as soon as the queue is empty, which is when the night is watching, not only at its end.
  if (night.status === "finished" || night.status === "watching") {
    return input.reportAt
      ? { label, tone: "gold", enabled: true, title: `Written at ${clock(Date.parse(input.reportAt))}.` }
      : { label, tone: "plain", enabled: true, title: "Every pull request has a verdict, but report.md is not written yet." };
  }
  return {
    label,
    tone: "off",
    enabled: false,
    title: "Ready once every pull request has a verdict. Shift-click for a preview so far.",
  };
}

/** What the crew mended, in one line: the Nurse's diagnosis, else the handoff to the Builder, and the size. */
function fixedOf(result: PrResult, receipt: Receipt | undefined): string {
  const handoff = result.handoffs?.find(({ to }) => to === "fixer");
  const what = receipt?.diagnosis?.summary || handoff?.reason || result.reason;
  const repair = receipt?.repair;
  if (!repair) return what;
  const size = `${plural(repair.files ?? 0, "file", "files")}, +${repair.linesAdded ?? 0} -${repair.linesRemoved ?? 0}`;
  return `${what} (${size})`;
}

function reportOf(
  input: SnapshotInput,
  snapshot: Omit<Snapshot, "hive">,
  parts: { cells: Cell[]; aside: AsideGroup[]; memory: Hive["memory"]; mergeOrder: Hive["mergeOrder"] },
): ReportView {
  const { night, budgets } = snapshot;
  const { cells, aside, memory, mergeOrder } = parts;
  const byPr = new Map(input.results.map((result) => [result.pr, result]));
  const count = (state: CellState) => cells.filter((cell) => cell.state === state).length;
  const good = cells.filter(({ state }) => state === "ready" || state === "repaired");
  const receipt = (pr: number) => input.receipts?.find((one) => one.pr === pr);

  const started = night.startedAt ? Date.parse(night.startedAt) : null;
  const finished = input.night?.finishedAt ? Date.parse(input.night.finishedAt) : null;
  const flaky = input.entries
    .filter(({ step }) => step === "flaky")
    .map(({ pr, fields }) => `#${pr} ${fields.check ?? "a check"} (${fields.result ?? "flaky"})`);
  const fallbacks = [
    ...new Set(
      input.entries
        .filter(({ kind, fields }) => kind === "note" && FALLBACK_NOTE.test(fields.note ?? ""))
        .map(({ fields }) => fields.note!),
    ),
  ];
  const { logCheck } = input;
  let log = "not checked";
  if (logCheck && logCheck.lines > 0) log = logCheck.intact ? "intact" : describeChain(logCheck);
  const meter = ({ used, limit }: Meter) => `${used} of ${limit}`;

  return {
    button: reportButtonOf(input, snapshot),
    final: night.status === "finished" || night.status === "watching",
    link: input.reportAt ? "/report.md" : null,
    headline: {
      date: night.folder,
      repo: night.repo,
      reviewed: count("ready") + count("repaired") + count("human") + count("outdated"),
      ready: good.length,
      needYou: count("human"),
    },
    ready: {
      prs: good.map(({ pr, state, link: url }) => ({ pr, link: url, repaired: state === "repaired" })),
      mergeOrder: mergeOrder ? { summary: mergeOrder.summary, groups: mergeOrder.groups } : null,
    },
    repaired: cells
      .filter(({ state }) => state === "repaired")
      .map(({ pr, link: url }) => ({ pr, link: url, fixed: fixedOf(byPr.get(pr)!, receipt(pr)) })),
    needsYou: aside.filter(({ prs }) => prs.length > 0),
    lessons: memory,
    numbers: [
      { label: "Started", value: started === null ? "not yet" : stamp(started) },
      { label: "Ended", value: finished === null ? "still running" : stamp(finished) },
      { label: "Duration", value: started === null ? "none" : durationText(((finished ?? input.now) - started) / 1000) },
      { label: "Restarts", value: String(input.entries.filter(({ kind }) => kind === "resumed").length) },
      { label: "Tirion runs", value: meter(budgets.tirionNight) },
      { label: "Model calls", value: meter(budgets.modelCalls) },
      { label: "Flaky checks", value: flaky.length === 0 ? "none" : flaky.join(", ") },
      { label: "Log", value: log },
      { label: "Fallbacks in force", value: fallbacks.length === 0 ? "none" : fallbacks.join(" ") },
    ],
  };
}
