import { parseLog } from "../../src/dashboard/parse-log.js";
import type { NightFile, QueueItem, SnapshotInput } from "../../src/dashboard/snapshot.js";
import type { PrResult } from "../../src/types.js";

export const T0 = Date.parse("2026-12-21T21:00:00Z");

/** A time as the night's log writes it, `sec` seconds into the night. */
export const stamp = (sec: number): string =>
  new Date(T0 + sec * 1000).toISOString().replace(".000Z", "+00:00");

/** Log lines at the given seconds, in the form of a real night's log. */
export const logOf = (...lines: [number, string][]): string =>
  lines.map(([sec, text]) => `${stamp(sec)} ${text}\n`).join("");

const ok = (pr: number, step: string, result: string, more = ""): [number, string][] => [
  [0, `pr=${pr} step=${step} result=${result}${more ? ` ${more}` : ""} duration_sec=2`],
];

/** The steps of a pull request that was fine as it was, from `at` seconds on. */
function readyPr(pr: number, at: number): [number, string][] {
  const steps: [string, string, string?][] = [
    ["sync", "up-to-date"],
    ["check", "pass", "install=pass lint=pass"],
    ["publish", "pushed", `repair_pr=${pr + 10}`],
    ["sonar", "passed", "issues=0"],
    ["repair", "not-needed"],
    ["republish", "skipped"],
    ["resonar", "skipped"],
    ["verdict", "ready", 'reason="nothing blocks it, and the crew changed no code"'],
  ];
  return steps.map(([step, result, more], index) => [
    at + index * 3,
    ok(pr, step, result, more)[0]![1],
  ]);
}

/** A night with one pull request ready, one repaired after a lesson, and a third that Tirion is repairing. */
export function runningLog(): string {
  return logOf(
    [0, "started queued=5"],
    [1, 'note="Tirion is real: repairs are made"'],
    [2, 'note="main 1a2b3c4: checks pass"'],
    ...readyPr(1, 10),
    [40, "heartbeat pending=3 in_progress=1 done=1 failed=0"],
    [50, "pr=2 step=sync result=merged duration_sec=4"],
    [60, "pr=2 step=check result=fail install=pass lint=fail duration_sec=30"],
    [70, "pr=2 step=publish result=pushed repair_pr=12 duration_sec=5"],
    [80, "pr=2 step=sonar result=failed issues=1 duration_sec=40"],
    [90, 'pr=2 step=handoff from=diagnoser to=fixer reason="pr-bug: A variable is unused."'],
    [95, "pr=2 step=budget tirion_runs=1 limit=20 last_hour=1 hour_limit=4"],
    [150, 'pr=2 step=tirion mode=real result=succeeded duration_sec=55 summary="Removed the \\"x\\" variable."'],
    [155, 'note="budget: 3 of 1500 model calls used"'],
    [160, "pr=2 step=repair result=repaired cause=pr-bug approved=true duration_sec=70"],
    [165, "pr=2 step=republish result=pushed repair_pr=12 duration_sec=4"],
    [200, "pr=2 step=resonar result=passed issues=0 duration_sec=30"],
    [201, 'pr=2 step=lesson-stored lesson="lint (unused variable): Cause: pr-bug. Fixed: The variable was removed."'],
    [202, 'pr=2 step=verdict result=repaired reason="nothing blocks it after the crew\'s repair" duration_sec=2'],
    [220, "heartbeat pending=2 in_progress=1 done=2 failed=0"],
    [300, "pr=3 step=sync result=merged duration_sec=4"],
    [310, "pr=3 step=check result=fail install=pass lint=fail duration_sec=20"],
    [320, "pr=3 step=publish result=pushed repair_pr=13 duration_sec=5"],
    [350, "pr=3 step=sonar result=passed issues=0 duration_sec=25"],
    [400, 'pr=3 step=handoff from=diagnoser to=fixer reason="pr-bug: Same unused variable."'],
    [520, "heartbeat pending=2 in_progress=1 done=2 failed=0"],
    [580, "heartbeat pending=2 in_progress=1 done=2 failed=0"],
  );
}

export const results: PrResult[] = [
  {
    pr: 1,
    verdict: "ready",
    reason: "nothing blocks it, and the crew changed no code",
    checks: [],
    startedAt: stamp(10),
    finishedAt: stamp(34),
  },
  {
    pr: 2,
    verdict: "repaired",
    reason: "nothing blocks it after the crew's repair",
    checks: [],
    startedAt: stamp(50),
    finishedAt: stamp(202),
  },
];

export const queue: QueueItem[] = [
  { pr: 1, status: "done" },
  { pr: 2, status: "done" },
  { pr: 3, status: "in_progress", startedAt: stamp(298) },
  { pr: 4, status: "pending" },
  { pr: 5, status: "pending" },
];

export const night: NightFile = {
  startedAt: stamp(0),
  modelCalls: 3,
  tirionRuns: [stamp(95)],
};

export const setup = [{ id: "gh", label: "gh on PATH", status: "ok" as const, help: "" }];

/** The input of a running night, ten minutes in. Replace what a test is about. */
export function input(changes: Partial<SnapshotInput> = {}): SnapshotInput {
  const text = runningLog();
  const entries = parseLog(text);
  return {
    now: T0 + 600_000,
    entries,
    lines: text.trim().split("\n"),
    results,
    queue,
    night,
    reportAt: null,
    repo: "acme/widgets",
    mode: "real",
    folder: "2026-12-21",
    hours: 6,
    limits: { tirionHour: 4, tirionNight: 20, modelCalls: 1500 },
    setup,
    ...changes,
  };
}

/** The same night with lines added at the end. */
export function withLog(...more: [number, string][]): Partial<SnapshotInput> {
  const text = runningLog() + logOf(...more);
  return { entries: parseLog(text), lines: text.trim().split("\n") };
}
