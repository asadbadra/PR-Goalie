import type { CheckResult, RepoProfile } from "../types.js";
import { runCommand } from "./run-command.js";

export interface CheckResults {
  install: CheckResult;
  /** In the profile's order. Empty when the install did not pass. */
  checks: CheckResult[];
}

export interface RunChecksOptions {
  /** Called after each command finishes, before the next one starts. */
  onResult?: (result: CheckResult) => void | Promise<void>;
  /** The profile sets no time limit for the install. Default 900. */
  installTimeoutSec?: number;
}

/** Installs the repository, then runs every check, even after one fails. */
export async function runChecks(
  repoPath: string,
  profile: RepoProfile,
  { onResult, installTimeoutSec = 900 }: RunChecksOptions = {},
): Promise<CheckResults> {
  async function run(name: string, command: string, timeoutSec: number): Promise<CheckResult> {
    const { status, durationSec, outputTail } = await runCommand(command, repoPath, timeoutSec);
    const result = { name, status, durationSec, outputTail };
    await onResult?.(result);
    return result;
  }

  const install: CheckResult =
    profile.install.trim() === ""
      ? {
          name: "install",
          status: "pass",
          durationSec: 0,
          outputTail: "Install step skipped: there is nothing to install.",
        }
      : await run("install", profile.install, installTimeoutSec);

  const checks: CheckResult[] = [];
  if (install.status === "pass") {
    for (const { name, command, timeoutSec } of profile.checks) {
      checks.push(await run(name, command, timeoutSec));
    }
  }
  return { install, checks };
}

/** True only when the install and every check passed. */
export function allPassed({ install, checks }: CheckResults): boolean {
  return [install, ...checks].every(({ status }) => status === "pass");
}
