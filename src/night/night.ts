import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createCrew } from "../agents/crew.js";
import { openLessons } from "../agents/lessons.js";
import { getModel } from "../agents/model.js";
import { type ReportInput, writeReport } from "../agents/reporter.js";
import { INSTALL_TIMEOUT_SEC } from "../checker/run-checks.js";
import { openRunLog, type RunLog, traceFilePath } from "../log/run-log.js";
import { settleWrites, writeTextAtomic } from "../state/atomic-file.js";
import { NightQueue, type QueueEntry } from "../state/queue.js";
import { createGitHub, type GhRunner, type OpenPr, runGh } from "../tools/github.js";
import { createPush, guardGh } from "../tools/guards.js";
import { createRedactor, type Redact } from "../tools/redact.js";
import { createSonarClient, type SonarClient } from "../tools/sonar.js";
import { runTirion } from "../tools/tirion.js";
import type { PrResult, RepoProfile } from "../types.js";
import { describeChecks, type MainState, type RunTirion } from "../workflow/crew-context.js";
import { createSteps } from "../workflow/crew-steps.js";
import { interruptedStep } from "../workflow/pr-workflow.js";
import { loadResults, saveResult } from "../workflow/results.js";
import type { StepName } from "../workflow/steps.js";
import { workQueue } from "../workflow/work-queue.js";
import { readIfExists } from "../scout/files.js";
import type { Receipt } from "../workflow/receipt.js";
import { checkMain, type MainBranchOptions, scoutMain } from "./main-branch.js";
import { changedSince, checkMergeOrder, describeMergeOrder, type MergeAdvice } from "./merge-order.js";
import type { Env, Settings, TirionMode } from "./settings.js";
import { NightState } from "./state.js";
import { createTirionGate } from "./tirion-gate.js";

/** What tests replace. */
export interface NightDeps {
  env?: Env;
  gh?: GhRunner;
  sonar?: SonarClient;
  getModel?: typeof getModel;
  /** Stands in for the real Tirion. */
  runTirion?: RunTirion;
  urlOf?: (repo: string) => string;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
  stateDir?: string;
  runsDir?: string;
  /** How often the wall clock is compared with the deadline. Default a minute. */
  watchEveryMs?: number;
  /** Waits before GitHub is tried again after a momentary failure. Default: really waits. */
  retryWait?: (seconds: number) => Promise<unknown>;
  /** Whether the tirion program is on PATH. Default true; the command line looks. */
  tirionAvailable?: boolean;
}

export interface Night {
  /** The night's folder, with its log, results and report. */
  readonly runDir: string;
  /** Works until the hours are over. Throws only when the night cannot start. */
  run(): Promise<void>;
  /** Starts nothing more, writes a last report, and waits until nothing is being written. */
  stop(reason: string): Promise<void>;
}

const MINUTE_MS = 60_000;
const WATCH_MS = 10 * MINUTE_MS;
const REPORT_EVERY = 10;
const AUTHOR = { name: "PR Goalie", email: "crew@pr-goalie.invalid" };

const NOTICES: Record<TirionMode, string | undefined> = {
  real: undefined,
  fake: "DRY RUN (--tirion fake): a stand-in took Tirion's place, and nothing was repaired.",
  off: "DRY RUN (--tirion off): repairs were switched off.",
};

const NO_MODEL = "The agents ran without a model: plain rules took their place.";
export const NO_TIRION_NOTICE =
  "FALLBACK: tirion is not on PATH, so no repair was tried; pull requests that need one are set aside for you.";
export const NO_SONAR_NOTICE =
  "FALLBACK: SONAR_PROJECT_KEY is not set, so the SonarQube gate steps were skipped; no pull request is called ready on gate grounds.";

/** Prepares a night, or takes up the one that was interrupted. Bad settings make it throw here. */
export async function openNight(settings: Settings, deps: NightDeps = {}): Promise<Night> {
  const { repo, workdir, limits } = settings;
  const { env = process.env, now = Date.now, sleep = delay, runsDir = "runs" } = deps;
  const { urlOf = (name) => `https://github.com/${name}.git` } = deps;
  // One state for each mode, so that a dry run cannot make the real night think its work is done.
  const nightName = `${encodeURIComponent(repo)}-${settings.tirion}`;
  const stateDir = join(deps.stateDir ?? "state", "nights", nightName);

  const state = await NightState.load(join(stateDir, "night.json"), {
    now: now(),
    hours: settings.hours,
    runsDir,
  });
  const callsBefore = state.modelCalls;
  const model = (deps.getModel ?? getModel)({
    env,
    maxModelCalls: Math.max(0, limits.modelCalls - callsBefore),
  });
  const queue = await NightQueue.load(join(stateDir, "queue.json"));
  await state.save();

  const runDir = join(runsDir, state.folder);
  const resultsFile = join(runDir, "results.json");
  const redact = createRedactor(env);
  const log = redactLog(openRunLog(state.folder, runsDir, { utc: true }), redact);
  // Read by Omega whenever it starts a run.
  env.OMEGA_TRACE_FILE ??= traceFilePath(state.folder, runsDir);

  const noTirion = settings.tirion === "real" && deps.tirionAvailable === false;
  const fallbacks = [noTirion && NO_TIRION_NOTICE, settings.projectKey === null && NO_SONAR_NOTICE].filter(
    (text): text is string => typeof text === "string",
  );
  // In the report's first line and in every comment. Unset on a night with everything set up.
  const notice = [NOTICES[settings.tirion], ...fallbacks].filter(Boolean).join(" ") || undefined;
  const stopping = new AbortController();
  const github = createGitHub(guardGh(repo, deps.gh ?? runGh), {
    wait: deps.retryWait,
    note: (message) => log.note(message),
  });
  const repoUrl = urlOf(repo);
  const mainOptions: MainBranchOptions = {
    repo, repoUrl, stateDir, redact, checkout: join(workdir, "main"),
  };
  const crew = createCrew({ model });
  const lessons = openLessons({
    file: join(stateDir, "lessons.json"),
    repo,
    night: state.folder,
    redact,
  });
  const tirion = createTirionGate({
    mode: settings.tirion,
    state,
    limits,
    log,
    now,
    available: !noTirion,
    run:
      deps.runTirion ??
      ((task, checkout) =>
        runTirion(task, checkout, {
          resultDir: join(runDir, "tirion"),
          sessionFile: join(stateDir, "tirion-sessions.json"),
        })),
  });

  /** Runs one agent, and saves how many model calls it took. */
  async function counted<Value>(work: Promise<Value>): Promise<Value> {
    try {
      return await work;
    } finally {
      const used = callsBefore + (model?.calls ?? 0);
      if (used !== state.modelCalls) {
        await state.setModelCalls(used);
        log.note(`budget: ${used} of ${limits.modelCalls} model calls used`);
      }
    }
  }

  let main: MainState | undefined;
  let open = new Map<number, OpenPr>();
  const currentMain = (): MainState => {
    if (main === undefined) throw new Error("main has not been checked yet");
    return main;
  };

  const steps = createSteps({
    repo,
    repoUrl,
    checkout: join(workdir, "pr"),
    runDir,
    projectKey: settings.projectKey,
    author: AUTHOR,
    main: currentMain,
    pullRequest: (pr) => {
      const found = open.get(pr);
      if (found === undefined) throw new Error(`pull request ${pr} is not open`);
      return found;
    },
    tirionFor: tirion.tirionFor,
    checkReruns: settings.checkReruns,
    deadline: () => state.deadline,
    now,
    repairObstacle: tirion.findSendBackObstacle,
    hasModel: model !== undefined,
    lessons,
    crew: {
      diagnose: (input, investigation) => counted(crew.diagnose(input, investigation)),
      review: (input) => counted(crew.review(input)),
    },
    github,
    sonar: deps.sonar ?? createSonarClient({ fetch, token: env.SONAR_TOKEN }),
    push: createPush(repo, repoUrl),
    log,
    redact,
    notice,
  });

  /** Queues every open PR whose own code or main has moved, and checks main when it is new. */
  async function refresh({ isStart }: { isStart: boolean }): Promise<void> {
    const sha = await github.getMainSha(repo);
    const scouted = main?.sha === sha ? main : await scoutMain(sha, mainOptions);
    const prs = (await github.listOpenPrs(repo))
      // Merging main into a PR for another branch would not show what its author wants.
      .filter(({ baseBranch }) => baseBranch === scouted.branch)
      .sort((a, b) => a.number - b.number)
      .slice(0, settings.maxPrs);
    open = new Map(prs.map((pr) => [pr.number, pr]));

    const waitingBefore = queue.counts().pending;
    const refs = prs.map(({ number, headSha, title }) => ({ pr: number, headSha, mainSha: sha, title }));
    await queue.add(refs, { retryFailed: isStart && !state.resumed });
    for (const { pr, status } of queue.entries) {
      if (open.has(pr) || (status !== "pending" && status !== "in_progress")) continue;
      await queue.markFailed(pr, "no longer open, or not among the PRs of this night");
    }
    if (isStart) await logStart();
    else if (queue.counts().pending > waitingBefore) {
      log.note(`watch: ${queue.counts().pending} pull requests to work on`);
    }

    if (main?.sha === sha) return;
    // Unknown until its checks are done, so that no PR is judged by an older main.
    main = undefined;
    const { checks, reused } = await checkMain(scouted, mainOptions);
    main = { ...scouted, baseline: checks };
    const { result } = describeChecks(checks);
    log.note(`main ${sha.slice(0, 7)}: checks ${result}${reused ? ", from before the restart" : ""}`);
  }

  async function logStart(): Promise<void> {
    const { pending, in_progress, done } = queue.counts();
    if (state.resumed) {
      const entry = queue.entries.find(({ status }) => status === "in_progress");
      const step = entry && ((await interruptedStep(entry, stateDir)) ?? "sync");
      const resuming = entry && step ? { pr: entry.pr, step } : undefined;
      log.resumed({ skipped: done, resuming });
    } else {
      log.started({ queued: pending + in_progress });
    }
    const modeNotice = NOTICES[settings.tirion];
    if (modeNotice !== undefined) log.note(modeNotice);
    else if (!noTirion) log.note("Tirion is real: repairs are made");
    for (const fallback of fallbacks) log.note(fallback);
    if (model === undefined) log.note(NO_MODEL);
  }

  let settled = 0;
  async function onSettled({ pr }: Readonly<QueueEntry>, error?: string): Promise<void> {
    if (error !== undefined) {
      const reason = redact(`could not be processed: ${error}`);
      log.event({ pr, step: "failed", reason });
      const at = new Date().toISOString();
      // In the report too, because nobody would look for it in the log.
      const failure = { pr, reason, checks: [], startedAt: at, finishedAt: at };
      await saveResult(resultsFile, { ...failure, verdict: "needs-human" });
    }
    settled += 1;
    if (settled % REPORT_EVERY === 0) await report();
  }

  /** For the report's first lines, when a model was missing for the whole night or for some of it. */
  function modelNotice(results: PrResult[]): string | undefined {
    if (model === undefined) return NO_MODEL;
    const without = results.filter(({ withoutModel }) => withoutModel).map(({ pr }) => `#${pr}`);
    return without.length > 0
      ? `The agents ran without a model for ${without.join(", ")}: plain rules took their place.`
      : undefined;
  }

  /** Never throws: a report that cannot be written must not end the night. */
  async function report({ useModel = true } = {}): Promise<void> {
    try {
      const results = await loadResults(resultsFile);
      const input: ReportInput = {
        date: state.folder,
        results,
        modelNotice: modelNotice(results),
        lessons: await lessons.storedTonight().catch(() => []),
        ...(mergeOrder && { mergeOrder: describeMergeOrder(mergeOrder), mergeOrderList: mergeOrder.order }),
        counts: queue.counts(),
        startedAt: state.startedAt,
        finishedAt: new Date(now()).toISOString(),
        budgets: [
          { name: "Tirion runs", used: state.tirionRuns, limit: limits.tirionRunsPerNight },
          { name: "Model calls", used: state.modelCalls, limit: limits.modelCalls },
        ],
      };
      const { markdown } = useModel
        ? await counted(crew.writeReport(input))
        : await writeReport(input, undefined);
      const heading = notice === undefined ? "" : `**${notice}**\n\n`;
      await writeTextAtomic(join(runDir, "report.md"), redact(heading + markdown));
    } catch (error) {
      log.note(`the report could not be written: ${messageOf(error)}`);
    }
  }

  let mergeOrder: MergeAdvice | undefined;

  /** Which of the night's good pull requests conflict with each other. Advice only, and never fatal. */
  async function adviseMerges(): Promise<MergeAdvice | undefined> {
    if (main === undefined) return undefined;
    try {
      const checkout = join(workdir, "pr");
      const base = `refs/remotes/origin/${main.branch}`;
      const good = (await loadResults(resultsFile)).filter(({ verdict }) => verdict === "ready" || verdict === "repaired");
      const candidates = [];
      for (const { pr } of good) {
        const receipt = JSON.parse((await readIfExists(join(runDir, "receipts", `pr-${pr}.json`))) ?? "null") as Receipt | null;
        const commit = receipt?.commits.repaired ?? receipt?.commits.synced;
        if (commit) candidates.push({ pr, commit, files: await changedSince(checkout, base, commit) });
      }
      const advice = await checkMergeOrder({ candidates, checkout, runDir, now });
      log.note(`merge order: ${describeMergeOrder(advice).summary}`);
      return advice;
    } catch (error) {
      log.note(`merge order: could not be worked out: ${messageOf(error)}`);
      return undefined;
    }
  }

  // A timer does not count the time a laptop sleeps, so the wall clock is compared with the deadline
  // on a timer of its own. Once it has passed, every wait ends and the night is closed properly.
  let deadlinePassed!: () => void;
  const deadlineReached = new Promise<void>((resolve) => {
    deadlinePassed = resolve;
  });
  const sleepOrDeadline = (ms: number) => Promise.race([sleep(ms), deadlineReached]);

  /** Waits until the time, because the hourly repair limit holds back everything that is left. */
  async function waitForRepairs(until: number, prs: number[]): Promise<void> {
    const at = new Date(until).toISOString();
    // The dashboard reads this as a pause: until when, and why.
    const pr = prs[0]!;
    log.event({ pr, step: "repairs-paused", until: at, reason: "hourly repair limit", waiting: prs.length });
    log.note(`the hourly repair limit holds back ${prs.map((pr) => `#${pr}`).join(", ")} until ${at}`);
    await sleepOrDeadline(Math.max(1, Math.min(until - now(), state.deadline - now())));
    log.event({ pr, step: "repairs-resumed" });
  }

  /** How many pull requests had settled when the merge advice and the report were last made. */
  let adviceAt = -1;
  let reportedAt = -1;

  /**
   * The morning report is ready as soon as the queue is empty, and is written again when more work
   * arrives and is done. The night's end writes the last one.
   */
  async function reportWhenQueueIsEmpty(): Promise<void> {
    const { pending, in_progress: inProgress } = queue.counts();
    if (main === undefined || pending + inProgress > 0 || stopping.signal.aborted) return;
    if (now() >= state.deadline || reportedAt === settled) return;
    mergeOrder = await adviseMerges();
    adviceAt = settled;
    // Without the model, as at a stop: the Dancer's summary is for the last report, and an early one
    // that is written again as more work arrives should not spend a model call each time.
    await report({ useModel: false });
    reportedAt = settled;
    log.note("the queue is empty: the morning report is written, and again if more work arrives");
  }

  async function work(): Promise<void> {
    await refresh({ isStart: true });
    while (!stopping.signal.aborted) {
      if (main !== undefined) {
        await workQueue({
          queue,
          steps,
          stateDir,
          runDir,
          timeoutsMs: stepTimeouts(main.profile, settings.checkReruns),
          stop: stopping.signal,
          mayStart: () => now() < state.deadline,
          onSettled,
          now,
          takeDeferral: tirion.takeDeferral,
          waitUntil: waitForRepairs,
        });
      }
      await reportWhenQueueIsEmpty();
      const left = state.deadline - now();
      if (left <= 0) break;
      await sleepOrDeadline(Math.min(WATCH_MS, left));
      if (stopping.signal.aborted || now() >= state.deadline) break;
      try {
        await refresh({ isStart: false });
      } catch (error) {
        log.note(`watch: could not look for changes, trying again later: ${messageOf(error)}`);
      }
    }
    if (stopping.signal.aborted) return;
    if (adviceAt !== settled) {
      mergeOrder = await adviseMerges();
      adviceAt = settled;
    }
    await report();
    await state.finish(now());
    log.finished(queue.counts());
  }

  return {
    runDir,
    async run() {
      const stopHeartbeat = log.startHeartbeat(() => queue.counts(), MINUTE_MS);
      const watch = setInterval(() => {
        if (now() >= state.deadline) deadlinePassed();
      }, deps.watchEveryMs ?? MINUTE_MS);
      watch.unref();
      try {
        await work();
      } finally {
        clearInterval(watch);
        stopHeartbeat();
      }
    },
    async stop(reason) {
      stopping.abort();
      log.note(`stopped by ${reason}: the same command carries on from here`);
      await report({ useModel: false });
      await settleWrites();
    },
  };
}

/**
 * Longer than a step's own limits add up to, so they only end a step that hangs. They depend on nothing
 * but the profile, because a PR can only be resumed with the limits it was started with.
 */
function stepTimeouts({ checks }: RepoProfile, reruns: number): Partial<Record<StepName, number>> {
  const checksMin =
    (INSTALL_TIMEOUT_SEC + checks.reduce((sum, { timeoutSec }) => sum + timeoutSec, 0)) / 60;
  // 15 minutes and the time to shut down, twice because of a lost connection.
  const tirionMin = 2 * 17;
  const spareMin = 60;
  // The longest delay a timer can hold.
  const ms = (minutes: number) => Math.min(Math.ceil(minutes * MINUTE_MS), 2 ** 31 - 1);
  return {
    sync: ms(tirionMin + spareMin),
    // A failing check can run again, as often as the reruns allow.
    check: ms(checksMin * (1 + reruns) + spareMin),
    // Two repairs of three attempts each, the checks the Diagnoser runs again, and the agents' thinking.
    repair: ms(6 * (tirionMin + checksMin) + checksMin + 2 * spareMin),
  };
}

/** Keeps secrets out of the log, whatever a command or a service answers. */
function redactLog(log: RunLog, redact: Redact): RunLog {
  return {
    ...log,
    note: (message) => log.note(redact(message)),
    event: ({ pr, ...fields }) => {
      const clean = Object.entries(fields).map(([name, value]) => [
        name,
        typeof value === "string" ? redact(value) : value,
      ]);
      log.event({ pr, ...(Object.fromEntries(clean) as typeof fields) });
    },
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
