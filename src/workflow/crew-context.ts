import type { createCrew } from "../agents/crew.js";
import type { LessonBook } from "../agents/lessons.js";
import { runChecks } from "../checker/run-checks.js";
import type { LogFields, RunLog } from "../log/run-log.js";
import type { GitHub, OpenPr } from "../tools/github.js";
import type { Push } from "../tools/guards.js";
import type { Redact } from "../tools/redact.js";
import type { SonarClient } from "../tools/sonar.js";
import type { TirionResult } from "../tools/tirion.js";
import type { Handoff, RanCheck, RepoProfile } from "../types.js";

export type RunTirion = (task: string, checkout: string) => Promise<TirionResult>;
export type StepLog = Pick<RunLog, "event">;

/** What the crew knows about main while it works on the PRs. */
export interface MainState {
  sha: string;
  branch: string;
  profile: RepoProfile;
  /** The install and the checks, as they went on main. */
  baseline: RanCheck[];
}

/** Everything the steps of a PR work with. */
export interface CrewContext {
  repo: string;
  repoUrl: string;
  /** The clone in which PRs are worked on, one at a time. */
  checkout: string;
  /** The night's folder. */
  runDir: string;
  /** The SonarQube project, or null when none is set: then the gate steps are skipped. */
  projectKey: string | null;
  author: { name: string; email: string };
  main: () => MainState;
  pullRequest: (pr: number) => OpenPr;
  /** Tirion for one PR. It throws `RepairStopped` when it may not run. */
  tirionFor: (pr: number) => RunTirion;
  /** Why no Tirion run may start now, or undefined when one may. */
  repairObstacle: () => string | undefined;
  /** Without a model nothing is investigated, sent back or remembered. */
  hasModel: boolean;
  lessons: LessonBook;
  crew: Pick<ReturnType<typeof createCrew>, "diagnose" | "review">;
  github: GitHub;
  sonar: SonarClient;
  push: Push;
  log: StepLog;
  redact: Redact;
  /** How many more times a failing check runs before it is diagnosed. Default 0. */
  checkReruns?: number;
  /** When the night ends, in milliseconds. */
  deadline?: () => number;
  now?: () => number;
  /** Put above every comment, for a night that must not look like a real one. */
  notice?: string;
}

/** The install and every check, in one list. Output is redacted here, before it is saved anywhere. */
export async function runAllChecks(
  checkout: string,
  profile: RepoProfile,
  redact: Redact,
): Promise<RanCheck[]> {
  const { install, checks } = await runChecks(checkout, profile);
  return [install, ...checks].map((check) => ({ ...check, outputTail: redact(check.outputTail) }));
}

export function describeChecks(checks: RanCheck[]): LogFields {
  if (checks.length === 0) return { result: "skipped" };
  return {
    result: checks.every(({ status }) => status === "pass") ? "pass" : "fail",
    ...Object.fromEntries(checks.map(({ name, status }) => [name, status])),
  };
}

export function logHandoff(log: StepLog, { pr, from, to, reason, overruled }: Handoff): void {
  log.event({ pr, step: "handoff", from, to, reason, overruled });
}
