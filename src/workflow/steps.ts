import type { PrRef } from "../state/queue.js";
import type { CheckResult, PrResult } from "../types.js";

/** What the sync step did. It is saved in the checkpoint, so it must be plain JSON. */
export interface SyncRecord {
  status: string;
}

export interface VerdictInput {
  pr: PrRef;
  sync: SyncRecord;
  checks: CheckResult[];
  startedAt: string;
}

/**
 * The bodies of the three steps. Each must be safe to run twice, because a killed step starts again.
 * `signal` fires when the step's time is up: a body that ignores it keeps running in the background.
 */
export interface PrSteps {
  sync(pr: PrRef, signal?: AbortSignal): Promise<SyncRecord>;
  check(pr: PrRef, signal?: AbortSignal): Promise<CheckResult[]>;
  verdict(input: VerdictInput, signal?: AbortSignal): Promise<PrResult>;
}

export const defaultSteps: PrSteps = {
  // Stubs until the Syncer and the Checker are passed in.
  sync: () => Promise.resolve({ status: "synced" }),
  check: () => Promise.resolve([]),
  verdict: (input) => Promise.resolve(judge(input)),
};

function judge({ pr, checks, startedAt }: VerdictInput): PrResult {
  const failed = checks.filter((check) => check.status !== "pass");
  let verdict: PrResult["verdict"] = "needs-human";
  let reason: string;
  if (failed.length > 0) {
    const names = failed.map(({ name, status }) => `${name} (${status})`);
    reason = `Failed checks: ${names.join(", ")}.`;
  } else if (checks.length === 0) {
    // No checks is no evidence, so it never counts as everything passing.
    reason = "No checks were run.";
  } else {
    verdict = "ready";
    reason = `All checks passed: ${checks.map(({ name }) => name).join(", ")}.`;
  }
  return {
    pr: pr.pr,
    verdict,
    reason,
    checks,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}
