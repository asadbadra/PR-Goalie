import { runCommand } from "../checker/run-command.js";
import type { Redact } from "../tools/redact.js";
import type { RanCheck, RepoProfile } from "../types.js";
import type { StepLog } from "./crew-context.js";

export interface RerunOptions {
  pr: number;
  checkout: string;
  profile: RepoProfile;
  /** How many more times a failing check runs. 0 runs none. */
  reruns: number;
  /** No rerun starts that could still be running at this moment. */
  deadline: number;
  now: () => number;
  redact: Redact;
  log: StepLog;
  /** Puts the checkout back as it was, after a run that may have written files. */
  reset: () => Promise<void>;
}

/**
 * Runs each failing check again before anyone diagnoses it. A check that passes once is flaky: it is
 * kept as a pass, with how often it failed. A check that fails every time stays as it was.
 */
export async function rerunFailures(checks: RanCheck[], options: RerunOptions): Promise<RanCheck[]> {
  const { checkout, profile, reruns, deadline, now, redact, log, pr } = options;
  const results: RanCheck[] = [];
  for (const check of checks) {
    const limit = profile.checks.find(({ name }) => name === check.name)?.timeoutSec;
    // The install is not a check: without it nothing ran, so it is never called flaky.
    if (check.status === "pass" || limit === undefined || reruns <= 0) {
      results.push(check);
      continue;
    }
    let runs = 1;
    let passed: RanCheck | undefined;
    while (runs <= reruns && passed === undefined && now() + limit * 1000 <= deadline) {
      const outcome = await runCommand(check.command, checkout, limit);
      await options.reset();
      runs += 1;
      if (outcome.status === "pass") {
        const { status, exitCode, durationSec, outputTail } = outcome;
        passed = { ...check, status, exitCode, durationSec, outputTail: redact(outputTail), flaky: { failed: runs - 1, runs } };
      }
    }
    if (passed) log.event({ pr, step: "flaky", check: check.name, result: `failed ${runs - 1} of ${runs} runs` });
    results.push(passed ?? check);
  }
  return results;
}
