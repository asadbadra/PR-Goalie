import type { NightQueue, QueueEntry } from "../state/queue.js";
import { type PrWorkflowDeps, runPr, todaysRunDir } from "./pr-workflow.js";

export interface WorkQueueDeps extends PrWorkflowDeps {
  queue: NightQueue;
  /** Asked before each PR. The first `false` ends the work and leaves the rest waiting. */
  mayStart?: () => boolean;
  /** Called after each PR, with the error when it failed. */
  onSettled?: (entry: Readonly<QueueEntry>, error?: string) => Promise<void>;
  /**
   * Called after a PR failed: the time its repair waits for, once, when it failed only because the hourly
   * limit stood in the way. That PR goes to the back of the queue instead of failing.
   */
  takeDeferral?: () => number | undefined;
  /** The wall clock. Default `Date.now`. */
  now?: () => number;
  /** Waits until the time, when nothing but deferred PRs is left. Says why in the log. */
  waitUntil?: (until: number, prs: number[]) => Promise<void>;
}

/** Works through the queue until nothing is waiting. A PR that fails is marked so, and the work goes on. */
export async function workQueue(deps: WorkQueueDeps): Promise<void> {
  const { queue, mayStart = () => true, onSettled, takeDeferral, now = Date.now, waitUntil, ...rest } = deps;
  /** For each deferred PR, when its repair may start. */
  const waiting = new Map<number, number>();
  const isWaiting = (pr: number) => (waiting.get(pr) ?? 0) > now();
  // Fixed at the start, so a night that passes midnight keeps one folder.
  const prDeps = { ...rest, runDir: rest.runDir ?? todaysRunDir() };
  for (let entry = await queue.next(); entry; entry = await queue.next()) {
    if (deps.stop?.aborted || !mayStart()) return;
    const { pr } = entry;
    if (isWaiting(pr)) {
      const open = queue.entries.filter(({ status }) => status === "pending" || status === "in_progress");
      if (open.some((other) => !isWaiting(other.pr))) {
        await queue.defer(pr);
      } else {
        const until = Math.min(...open.map((other) => waiting.get(other.pr)!));
        await waitUntil?.(until, open.map((other) => other.pr));
        // Without a way to wait, the time is up as far as this loop can tell.
        if (!waitUntil) waiting.clear();
      }
      continue;
    }
    await queue.markStarted(pr);
    let problem: string | undefined;
    try {
      await runPr(entry, prDeps);
    } catch (error) {
      // Interrupted, not failed: it stays in progress, and a restart takes it up again.
      if (deps.stop?.aborted) return;
      problem = error instanceof Error ? error.message : String(error);
    }
    const until = problem === undefined ? undefined : takeDeferral?.();
    if (until !== undefined) {
      waiting.set(pr, until);
      await queue.defer(pr);
      continue;
    }
    if (problem === undefined) await queue.markDone(pr);
    else await queue.markFailed(pr, problem);
    await onSettled?.(entry, problem);
  }
}
