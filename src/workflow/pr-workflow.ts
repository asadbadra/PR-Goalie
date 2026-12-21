import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  type AgentWorkflowCheckpoint,
  createOmega,
  defineWorkflow,
  type JsonObject,
  type JsonValue,
  type ToolDefinition,
  toolStep,
} from "@future-agi/omega-core";
import { writeJsonAtomic } from "../state/atomic-file.js";
import type { PrRef } from "../state/queue.js";
import type { PrResult } from "../types.js";
import { saveResult } from "./results.js";
import { type PrRecord, type PrSteps, STEP_NAMES, type StepName } from "./steps.js";

export interface PrWorkflowDeps {
  steps: PrSteps;
  /** Where checkpoints are kept, under `checkpoints/`. Default `state`. */
  stateDir?: string;
  /** The night's folder, which gets `results.json`. Default `runs/<today>`. */
  runDir?: string;
  /**
   * Default 30 minutes for each step. A PR can only be resumed with the limits it was started with:
   * Omega takes other limits for another workflow.
   */
  timeoutsMs?: Partial<Record<StepName, number>>;
  /** Once it fires, no step starts and the result of a running one is not saved. */
  stop?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 30 * 60_000;

/**
 * Takes one PR through all the steps, and saves its result. After a kill, calling it again
 * carries on from the last finished step. Throws when a step fails or runs out of time.
 */
export async function runPr(ref: PrRef, deps: PrWorkflowDeps): Promise<PrResult> {
  const pr: PrRef = { pr: ref.pr, headSha: ref.headSha, mainSha: ref.mainSha };
  const file = checkpointFile(deps.stateDir, pr.pr);
  const { workflow, tools } = buildWorkflow(deps);
  const runner = new AgentWorkflowRunner({
    runtime: createOmega({ tools }).runtime,
    // Every step is safe to repeat. A journal would refuse to run an interrupted one again.
    journal: false,
    // Awaited before the next step starts, so a finished step is always on disk.
    onCheckpoint: (checkpoint) => writeJsonAtomic(file, checkpoint),
  });

  const checkpoint = await loadCheckpoint(file, pr);
  const run = checkpoint
    ? await runner.resume(workflow, { input: checkpoint.state.input ?? {} }, { checkpoint })
    : await runner.run(workflow, { input: { pr: { ...pr }, startedAt: new Date().toISOString() } });
  if (run.status !== "succeeded") {
    const { error } = run.output as { error?: string };
    throw new Error(error ?? `The workflow for PR ${pr.pr} ended as ${run.status}.`);
  }

  const result = run.output as unknown as PrResult;
  // Saved before the checkpoint goes, so a kill in between cannot lose it.
  await saveResult(join(deps.runDir ?? todaysRunDir(), "results.json"), result);
  await rm(file, { force: true });
  return result;
}

/** The step at which `runPr` will take up this PR again, or undefined when it will start from the first. */
export async function interruptedStep(
  ref: PrRef,
  stateDir?: string,
): Promise<StepName | undefined> {
  const checkpoint = await loadCheckpoint(checkpointFile(stateDir, ref.pr), ref);
  // Not from its next steps: a step that failed or was stopped leaves that list empty.
  return checkpoint && STEP_NAMES.find((name) => !checkpoint.completedNodeIds.includes(name));
}

function checkpointFile(stateDir = "state", pr: number): string {
  return join(stateDir, "checkpoints", `pr-${pr}.json`);
}

/** `runs/<YYYY-MM-DD>`, by the local clock. */
export function todaysRunDir(now = new Date()): string {
  const part = (value: number) => String(value).padStart(2, "0");
  return join("runs", `${now.getFullYear()}-${part(now.getMonth() + 1)}-${part(now.getDate())}`);
}

function buildWorkflow(deps: PrWorkflowDeps) {
  const { steps, stop, timeoutsMs = {} } = deps;
  const refuseIfStopped = (name: StepName) => {
    if (stop?.aborted) throw new Error(`The program is stopping, at the ${name} step.`);
  };

  const tools = STEP_NAMES.map((name) =>
    stepTool(name, async (record, signal) => {
      refuseIfStopped(name);
      // Each step hands everything known so far to the next one.
      const output =
        name === "verdict"
          ? await steps.verdict(record, signal)
          : { ...record, [name]: await steps[name](record, signal) };
      // Its commands may have been stopped with the program, which would make this a false result.
      refuseIfStopped(name);
      return output;
    }),
  );

  const { workflow } = defineWorkflow({
    id: "pr-goalie-pr",
    name: "PR Goalie: one pull request",
    steps: STEP_NAMES.map((name, index) =>
      toolStep(name, tools[index]!, {
        ...(index > 0 && { inputFrom: `nodes.${STEP_NAMES[index - 1]}.content` }),
        config: { timeoutMs: timeoutsMs[name] ?? DEFAULT_TIMEOUT_MS },
      }),
    ),
  });
  return { workflow, tools };
}

function stepTool(
  name: StepName,
  body: (record: PrRecord, signal?: AbortSignal) => Promise<object>,
): ToolDefinition {
  return {
    name,
    description: `The ${name} step of one pull request.`,
    inputSchema: { type: "object" },
    execute: async (input: JsonObject, context): Promise<JsonValue> =>
      (await body(input as unknown as PrRecord, context.signal)) as JsonValue,
  };
}

/** The saved checkpoint, when it is readable and belongs to this version of the PR. */
async function loadCheckpoint(file: string, pr: PrRef): Promise<AgentWorkflowCheckpoint | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const checkpoint = JSON.parse(text) as AgentWorkflowCheckpoint;
    const saved = (checkpoint.state.input as unknown as PrRecord).pr;
    const same = saved.headSha === pr.headSha && saved.mainSha === pr.mainSha;
    return same ? checkpoint : undefined;
  } catch {
    // Damaged from outside. Every step can be repeated, so starting over is safe.
    return undefined;
  }
}
