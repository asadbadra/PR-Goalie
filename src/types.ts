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
}

export interface PrResult {
  pr: number;
  verdict: "ready" | "repaired" | "needs-human" | "outdated";
  reason: string;
  checks: CheckResult[];
  startedAt: string;
  finishedAt: string;
}
