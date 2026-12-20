import type { NightQueue } from "../state/queue.js";
import { type PrWorkflowDeps, runPr, todaysRunDir } from "./pr-workflow.js";

export interface NightDeps extends PrWorkflowDeps {
  queue: NightQueue;
}

/** Works through the queue until nothing is waiting. A PR that fails is marked so, and the night goes on. */
export async function runNight({ queue, ...deps }: NightDeps): Promise<void> {
  // Fixed at the start, so a night that passes midnight keeps one folder.
  const prDeps = { ...deps, runDir: deps.runDir ?? todaysRunDir() };
  for (let entry = await queue.next(); entry; entry = await queue.next()) {
    const { pr } = entry;
    await queue.markStarted(pr);
    try {
      await runPr(entry, prDeps);
    } catch (error) {
      await queue.markFailed(pr, error instanceof Error ? error.message : String(error));
      continue;
    }
    await queue.markDone(pr);
  }
}
