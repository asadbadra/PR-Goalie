import type { CheckResult, RanCheck, RepoProfile } from "../types.js";
import { runCommand } from "./run-command.js";

export interface CheckResults {
  install: RanCheck;
  /** In the profile's order. Empty when the install did not pass. */
  checks: RanCheck[];
}

export interface RunChecksOptions {
  /** Called after each command finishes, before the next one starts. */
  onResult?: (result: RanCheck) => void | Promise<void>;
  /** The profile sets no time limit for the install. Default 900. */
  installTimeoutSec?: number;
}

export const INSTALL_TIMEOUT_SEC = 900;

/** Installs the repository, then runs every check, even after one fails. */
export async function runChecks(
  repoPath: string,
  profile: RepoProfile,
  { onResult, installTimeoutSec = INSTALL_TIMEOUT_SEC }: RunChecksOptions = {},
): Promise<CheckResults> {
  async function run(name: string, command: string, timeoutSec: number): Promise<RanCheck> {
    const { status, exitCode, durationSec, outputTail } = await runCommand(command, repoPath, timeoutSec);
    const result = { name, command, status, exitCode, durationSec, outputTail };
    await onResult?.(result);
    return result;
  }

  const install: RanCheck =
    profile.install.trim() === ""
      ? {
          name: "install",
          command: "",
          status: "pass",
          durationSec: 0,
          outputTail: "Install step skipped: there is nothing to install.",
        }
      : await run("install", profile.install, installTimeoutSec);

  const checks: RanCheck[] = [];
  if (install.status === "pass") {
    for (const { name, command, timeoutSec } of profile.checks) {
      checks.push(await run(name, command, timeoutSec));
    }
  }
  return { install, checks };
}

/** True only when the install and every check passed. */
export function allPassed(results: { install: CheckResult; checks: CheckResult[] }): boolean {
  const { install, checks } = results;
  return [install, ...checks].every(({ status }) => status === "pass");
}
