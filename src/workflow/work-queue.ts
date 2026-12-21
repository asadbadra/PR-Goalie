import type { NightQueue, QueueEntry } from "../state/queue.js";
import { type PrWorkflowDeps, runPr, todaysRunDir } from "./pr-workflow.js";

export interface WorkQueueDeps extends PrWorkflowDeps {
  queue: NightQueue;
  /** Asked before each PR. The first `false` ends the work and leaves the rest waiting. */
  mayStart?: () => boolean;
  /** Called after each PR, with the error when it failed. */
  onSettled?: (entry: Readonly<QueueEntry>, error?: string) => Promise<void>;
}

/** Works through the queue until nothing is waiting. A PR that fails is marked so, and the work goes on. */
export async function workQueue(deps: WorkQueueDeps): Promise<void> {
  const { queue, mayStart = () => true, onSettled, ...rest } = deps;
  // Fixed at the start, so a night that passes midnight keeps one folder.
  const prDeps = { ...rest, runDir: rest.runDir ?? todaysRunDir() };
  for (let entry = await queue.next(); entry; entry = await queue.next()) {
    if (deps.stop?.aborted || !mayStart()) return;
    const { pr } = entry;
    await queue.markStarted(pr);
    let problem: string | undefined;
    try {
      await runPr(entry, prDeps);
    } catch (error) {
      // Interrupted, not failed: it stays in progress, and a restart takes it up again.
      if (deps.stop?.aborted) return;
      problem = error instanceof Error ? error.message : String(error);
    }
    if (problem === undefined) await queue.markDone(pr);
    else await queue.markFailed(pr, problem);
    await onSettled?.(entry, problem);
  }
}
