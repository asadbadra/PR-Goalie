import type { TirionResult } from "../tools/tirion.js";
import type { RunTirion, StepLog } from "../workflow/crew-context.js";
import { RepairDeferred, RepairStopped } from "../workflow/steps.js";
import type { Limits, TirionMode } from "./settings.js";
import type { NightState } from "./state.js";

export interface TirionGateOptions {
  mode: TirionMode;
  state: NightState;
  limits: Limits;
  log: StepLog;
  now: () => number;
  /** The real Tirion. */
  run: RunTirion;
  /** Whether the tirion program was found. Default true. */
  available?: boolean;
}

export const NO_TIRION = "tirion is not on PATH, so no repair was tried";

const HOUR_MS = 60 * 60 * 1000;
const PAUSE_MS = 30 * 60 * 1000;

// Whole phrases: a failed repair of a login page also talks about logging in.
const USAGE_LIMIT =
  /usage limit|rate limit|limit reached|quota exceeded|out of credit|credit balance|too many requests/i;
const SIGN_IN =
  /not (?:signed|logged) in|(?:please|must|need to) (?:sign|log) ?in|sign-?in (?:required|expired)|session expired|authentication (?:failed|required|error)|invalid api key/i;

/** Tirion's own account is what stopped the run, so the next one would end the same way. */
export function isAccountProblem({ status, summary }: TirionResult): boolean {
  return status === "failed" && (USAGE_LIMIT.test(summary) || SIGN_IN.test(summary));
}

const fakeTirion: RunTirion = () =>
  Promise.resolve({
    status: "failed",
    summary: "Stand-in for Tirion: no change was made.",
    exitCode: 1,
    durationSec: 0,
    resultFile: "none",
  });

export interface TirionGate {
  tirionFor(pr: number): RunTirion;
  /** Why no run may start now, or undefined when one may. */
  findObstacle(): string | undefined;
  /**
   * Why a repair that is sent back cannot be made again now: any obstacle, and the hourly limit too.
   * A repair already made is not undone to wait, so here the hourly limit cannot be waited for.
   */
  findSendBackObstacle(): string | undefined;
  /** The time a deferral waits for, once, or undefined when the last failure was not a deferral. */
  takeDeferral(): number | undefined;
}

/** The one door to Tirion. It keeps the budgets, and holds repairs back while Tirion's account cannot be used. */
export function createTirionGate(options: TirionGateOptions): TirionGate {
  const { mode, state, limits, log, now } = options;
  const run = mode === "fake" ? fakeTirion : options.run;

  function findObstacle(): string | undefined {
    if (mode === "off") return "repairs are switched off";
    if (mode === "real" && options.available === false) return NO_TIRION;
    if (now() >= state.deadline) return "the night ended before the repair";
    if (now() < state.pausedUntil) return "repairs are paused: Tirion's account cannot be used now";
    if (state.tirionRuns >= limits.tirionRunsPerNight) return "repair budget used";
    // Only the hour's limit: the PR waits for it, unless the night ends first.
    return freeAt() >= state.deadline
      ? "repair budget used: the hourly limit allows no run before the night ends"
      : undefined;
  }

  /** When the hourly limit lets a run start. Now, when it does. */
  const freeAt = () => state.nextRunFreeAt(now(), limits.tirionRunsPerHour, HOUR_MS);

  let deferral: number | undefined;
  function guardHour(): void {
    if (mode === "off" || findObstacle() !== undefined) return;
    const until = freeAt();
    if (until <= now()) return;
    deferral = until;
    throw new RepairDeferred(until);
  }
  const takeDeferral = () => {
    const until = deferral;
    deferral = undefined;
    return until;
  };

  const tirionFor = (pr: number): RunTirion => async (task, checkout) => {
    const obstacle = findObstacle();
    if (obstacle !== undefined) {
      log.event({ pr, step: "tirion", result: "not-started", reason: obstacle });
      throw new RepairStopped(obstacle);
    }
    guardHour();
    if (state.pausedUntil > 0) {
      await state.pauseUntil(undefined);
      log.event({ pr, step: "repairs-resumed" });
    }

    // Counted before it starts, so that a kill cannot give the run back.
    await state.addTirionRun(now());
    log.event({
      pr,
      step: "budget",
      tirion_runs: state.tirionRuns,
      limit: limits.tirionRunsPerNight,
      last_hour: state.tirionRunsSince(now() - HOUR_MS),
      hour_limit: limits.tirionRunsPerHour,
    });
    const result = await run(task, checkout);
    log.event({
      pr,
      step: "tirion",
      mode,
      result: result.status,
      duration_sec: Math.round(result.durationSec),
      summary: result.summary.slice(0, 300),
    });

    if (isAccountProblem(result)) {
      const until = now() + PAUSE_MS;
      await state.pauseUntil(until);
      log.event({ pr, step: "repairs-paused", until: new Date(until).toISOString() });
      throw new RepairStopped("Tirion's account reached its limit or is signed out");
    }
    return result;
  };
  const findSendBackObstacle = () =>
    findObstacle() ?? (mode !== "off" && freeAt() > now() ? "the hourly limit on repairs is reached" : undefined);
  return { tirionFor, findObstacle, findSendBackObstacle, takeDeferral };
}
