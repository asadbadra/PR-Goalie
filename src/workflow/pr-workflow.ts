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
import { defaultSteps, type PrSteps, type VerdictInput } from "./steps.js";

export type StepName = keyof PrSteps;

export interface PrWorkflowDeps {
  /** Step bodies that replace the defaults. */
  steps?: Partial<PrSteps>;
  /** Where checkpoints are kept, under `checkpoints/`. Default `state`. */
  stateDir?: string;
  /** The night's folder, which gets `results.json`. Default `runs/<today>`. */
  runDir?: string;
  timeoutsMs?: Partial<Record<StepName, number>>;
}

const MINUTE = 60_000;
const DEFAULT_TIMEOUTS_MS: Record<StepName, number> = {
  sync: 20 * MINUTE,
  check: 30 * MINUTE,
  verdict: MINUTE,
};

/**
 * Takes one PR through sync, check and verdict, and saves its result. After a kill, calling it again
 * carries on from the last finished step. Throws when a step fails or runs out of time.
 */
export async function runPr(ref: PrRef, deps: PrWorkflowDeps = {}): Promise<PrResult> {
  const pr: PrRef = { pr: ref.pr, headSha: ref.headSha, mainSha: ref.mainSha };
  const file = join(deps.stateDir ?? "state", "checkpoints", `pr-${pr.pr}.json`);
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

/** `runs/<YYYY-MM-DD>`, by the local clock. */
export function todaysRunDir(now = new Date()): string {
  const part = (value: number) => String(value).padStart(2, "0");
  return join("runs", `${now.getFullYear()}-${part(now.getMonth() + 1)}-${part(now.getDate())}`);
}

function buildWorkflow(deps: PrWorkflowDeps) {
  const steps = { ...defaultSteps, ...deps.steps };
  const timeouts = { ...DEFAULT_TIMEOUTS_MS, ...deps.timeoutsMs };

  // Each step hands everything known so far to the next one.
  const sync = stepTool("sync", async ({ pr, startedAt }, signal) => ({
    pr,
    startedAt,
    sync: await steps.sync(pr, signal),
  }));
  const check = stepTool("check", async ({ pr, startedAt, sync }, signal) => ({
    pr,
    startedAt,
    sync,
    checks: await steps.check(pr, signal),
  }));
  const verdict = stepTool("verdict", ({ pr, startedAt, sync, checks }, signal) =>
    steps.verdict({ pr, startedAt, sync, checks }, signal),
  );

  const { workflow } = defineWorkflow({
    id: "pr-goalie-pr",
    name: "PR Goalie: one pull request",
    steps: [
      toolStep("sync", sync, { config: { timeoutMs: timeouts.sync } }),
      toolStep("check", check, {
        inputFrom: "nodes.sync.content",
        config: { timeoutMs: timeouts.check },
      }),
      toolStep("verdict", verdict, {
        inputFrom: "nodes.check.content",
        config: { timeoutMs: timeouts.verdict },
      }),
    ],
  });
  return { workflow, tools: [sync, check, verdict] };
}

function stepTool(
  name: StepName,
  body: (input: VerdictInput, signal?: AbortSignal) => Promise<object>,
): ToolDefinition {
  return {
    name,
    description: `The ${name} step of one pull request.`,
    inputSchema: { type: "object" },
    execute: async (input: JsonObject, context): Promise<JsonValue> =>
      (await body(input as unknown as VerdictInput, context.signal)) as JsonValue,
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
    const saved = (checkpoint.state.input as unknown as VerdictInput).pr;
    const same = saved.headSha === pr.headSha && saved.mainSha === pr.mainSha;
    return same ? checkpoint : undefined;
  } catch {
    // Damaged from outside. Every step can be repeated, so starting over is safe.
    return undefined;
  }
}
