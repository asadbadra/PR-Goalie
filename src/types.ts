export interface RepoProfile {
  /** An empty string means there is nothing to install. */
  install: string;
  checks: { name: string; command: string; timeoutSec: number }[];
  protectedPaths: string[];
  source: "detected" | "nightshift.yml";
}

export interface CheckResult {
  name: string;
  status: "pass" | "fail" | "timeout";
  durationSec: number;
  outputTail: string;
  /** Set on a check that failed, then passed when run again: how many of its runs failed. */
  flaky?: { failed: number; runs: number };
}

/** A check's result with the command that gave it, so that whoever repairs it can run it too. */
export interface RanCheck extends CheckResult {
  command: string;
  /** Null when a signal ended the command or nothing was run. Absent in records written before it was kept. */
  exitCode?: number | null;
}

/** One agent passing a pull request on. */
export interface Handoff {
  from: "diagnoser" | "reviewer";
  to: "fixer" | "human";
  pr: number;
  reason: string;
  /** Set when the model asked for something else: what it asked for, and the rule that forbids it. */
  overruled?: string;
}

export interface PrResult {
  pr: number;
  verdict: "ready" | "repaired" | "needs-human" | "outdated";
  reason: string;
  checks: CheckResult[];
  startedAt: string;
  finishedAt: string;
  /** The rest is there only when the pull request was red. */
  handoffs?: Handoff[];
  /** How many earlier lessons were used. */
  lessonsUsed?: number;
  /** An agent had no usable answer from a model, and plain rules took its place. */
  withoutModel?: boolean;
}
