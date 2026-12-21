import type { Diagnosis } from "../agents/diagnoser.js";
import type { Review } from "../agents/reviewer.js";
import type { GateEvidence } from "../judge/rules.js";
import type { PrRef } from "../state/queue.js";
import type { SonarIssue } from "../tools/sonar.js";
import type { PrResult, RanCheck } from "../types.js";
import type { RepairResult } from "./fix.js";
import type { SyncResult } from "./sync.js";

// Everything here is saved in the checkpoint, so it must be plain JSON.

export interface SyncRecord {
  status: SyncResult["status"];
  branch: string;
  /** The commit that the later steps work on. */
  sha: string;
  emptyAgainstMain: boolean;
  /** Why Tirion was not allowed to resolve the conflicts. */
  stopped?: string;
}

export interface PublishRecord {
  sha: string;
  /** The number of the crew's draft pull request. */
  repairPr: number;
}

export interface SonarRecord {
  /** `timeout` means not analysed. It never counts as a pass. */
  gate: GateEvidence;
  /** Open issues, and security hotspots nobody has reviewed. */
  issues: SonarIssue[];
}

export interface RepairRecord {
  diagnosis: Diagnosis;
  /** Why the repair was not started or not finished. */
  stopped?: string;
  loop?: Pick<RepairResult, "status" | "reason" | "finalChecks" | "stats"> & { attempts: number };
  /** The repair's commit, when the repair worked. */
  commit?: string;
  review?: Review;
}

/** Everything known about a PR so far. A step that had nothing to do leaves null. */
export interface PrRecord {
  pr: PrRef;
  startedAt: string;
  sync: SyncRecord;
  /** The install first, then the profile's checks. Empty when the sync already decided the verdict. */
  check: RanCheck[];
  publish: PublishRecord | null;
  sonar: SonarRecord | null;
  repair: RepairRecord | null;
  /** Publish and sonar once more, for a branch that was repaired. */
  republish: PublishRecord | null;
  resonar: SonarRecord | null;
}

export const STEP_NAMES = [
  "sync",
  "check",
  "publish",
  "sonar",
  "repair",
  "republish",
  "resonar",
  "verdict",
] as const;
export type StepName = (typeof STEP_NAMES)[number];
type RecordStep = Exclude<StepName, "verdict">;

/**
 * The bodies of the steps. Each must be safe to run twice, because a killed step starts again. The
 * record holds what the steps before it returned; the fields of later steps are not there yet.
 * `signal` fires when the step's time is up: a body that ignores it keeps running in the background.
 */
export type PrSteps = {
  [Name in RecordStep]: (record: PrRecord, signal?: AbortSignal) => Promise<PrRecord[Name]>;
} & {
  verdict(record: PrRecord, signal?: AbortSignal): Promise<PrResult>;
};

/** Thrown in place of a Tirion run that may not start, or that showed that no other should. */
export class RepairStopped extends Error {
  override readonly name = "RepairStopped";
}

/** The sync alone decides the verdict: there is nothing left to check, or nothing that can be. */
export function isDecided({ emptyAgainstMain, status }: SyncRecord): boolean {
  return emptyAgainstMain || status === "unresolved";
}
