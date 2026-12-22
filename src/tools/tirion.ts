import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  createShellSubagentProfile,
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  type ToolDefinition,
} from "@future-agi/omega-core";

export type TirionStatus = "succeeded" | "failed" | "timed_out" | "connection_lost" | "cancelled";

export interface TirionResult {
  status: TirionStatus;
  /** Tirion's final message, or why there is none. */
  summary: string;
  exitCode: number;
  /** Wall-clock time of the whole run. */
  durationSec: number;
  resultFile: string;
}

export interface TirionOptions {
  /** The program, and any arguments that go before Tirion's own. */
  command?: readonly [string, ...string[]];
  /**
   * Where result files go. Keep it outside the checkout, so they are never committed to a PR. Night
   * runs should pass `runs/<date>/tirion`, so the result files are kept as evidence.
   */
  resultDir?: string;
  /** Where Omega records each Tirion session. */
  sessionFile?: string;
  timeoutSec?: number;
  /** Tirion stops itself at `timeoutSec`; Omega kills it if it has not exited this long after. Default 60. */
  shutdownGraceSec?: number;
  maxModelRequests?: number;
}

/**
 * Omega passes on little more than PATH and HOME. These locate Tirion's and Claude Code's sign-in
 * folders. Tokens are left out on purpose.
 */
const PASSED_ENV = [
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PATHEXT",
  "ComSpec",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "CLAUDE_CONFIG_DIR",
];

/** Only the crew pushes. Git started by Tirion gets no stored credentials and a push address that does not exist. */
const NO_PUSH_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "credential.helper",
  GIT_CONFIG_VALUE_0: "",
  GIT_CONFIG_KEY_1: "remote.origin.pushurl",
  GIT_CONFIG_VALUE_1: "disabled://tirion-must-not-push",
};

/** Hands one task to Tirion, unattended, in `checkout`. A run that fails is returned, never thrown. */
export async function runTirion(
  task: string,
  checkout: string,
  options: TirionOptions = {},
): Promise<TirionResult> {
  const startedAt = performance.now();
  const durationSec = () => Math.round(performance.now() - startedAt) / 1000;
  const [program, ...leadingArgs] = options.command ?? ["tirion"];
  const timeoutSec = options.timeoutSec ?? 900;
  const root = resolve(checkout);
  const resultDir = resolve(options.resultDir ?? join("state", "tirion"));
  // A new file per call, so an earlier run's result can never be read as this one's.
  const resultFile = join(resultDir, `${randomUUID()}.json`);

  const sandbox = new LocalSandbox({ mode: "local", root, env: childEnv() });
  const supervisor = new SubagentSupervisor({
    store: new FileSubagentSessionStore(
      resolve(options.sessionFile ?? join(".omega", "tirion-sessions.json")),
    ),
  });
  try {
    await mkdir(resultDir, { recursive: true });
    const profile = createShellSubagentProfile({
      id: "tirion",
      name: "Tirion",
      command: program,
      args: [
        ...leadingArgs,
        "--prompt", "-",
        "--cd", root,
        "--access", "workspace",
        "--format", "result-json",
        "--result-file", resultFile,
        "--timeout", String(timeoutSec),
        "--max-model-requests", String(options.maxModelRequests ?? 40),
        "--prompt-permission-mode", "allow-and-record",
      ],
      timeoutMs: (timeoutSec + (options.shutdownGraceSec ?? 60)) * 1000,
    });
    const session = await supervisor.start({ task, profile, sandbox });
    const { status, result, error } = await supervisor.wait(session.id);
    const exitCode = result?.exitCode ?? 1;
    const report = await readReport(resultFile);

    return {
      status: classify(status, exitCode, report?.outcome),
      summary:
        report?.finalText ||
        report?.error ||
        result?.stderr.trim() ||
        error ||
        `Tirion exited with code ${exitCode} and left no readable result.`,
      exitCode,
      durationSec: durationSec(),
      resultFile,
    };
  } catch (error) {
    return {
      status: "failed",
      summary: error instanceof Error ? error.message : String(error),
      exitCode: 1,
      durationSec: durationSec(),
      resultFile,
    };
  } finally {
    supervisor.dispose();
    await sandbox.dispose();
  }
}

/** `runTirion` as an Omega tool, for a workflow's `toolStep`. A failed run is the step's output, not an error. */
export function createTirionTool(options: TirionOptions = {}): ToolDefinition {
  return {
    name: "run_tirion",
    description: "Hand one code change to Tirion in a checked-out repository.",
    mutating: true,
    inputSchema: {
      type: "object",
      properties: { task: { type: "string" }, checkout: { type: "string" } },
      required: ["task", "checkout"],
      additionalProperties: false,
    },
    execute: async ({ task, checkout }) => {
      if (typeof task !== "string" || typeof checkout !== "string") {
        throw new TypeError("run_tirion needs a task and a checkout, both strings.");
      }
      return { ...(await runTirion(task, checkout, options)) };
    },
  };
}

function childEnv(): Record<string, string> {
  const env: Record<string, string> = { ...NO_PUSH_ENV };
  for (const name of PASSED_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function classify(session: string, exitCode: number, outcome: string | undefined): TirionStatus {
  if (session === "cancelled") return "cancelled";
  if (session === "timed_out" || exitCode === 143) return "timed_out";
  if (exitCode === 75) return "connection_lost";
  // Exit code 0 alone is not enough: without a completed result there is no evidence of the work.
  return session === "succeeded" && outcome === "completed" ? "succeeded" : "failed";
}

interface TirionReport {
  outcome?: string;
  finalText?: string;
  error?: string;
}

async function readReport(file: string): Promise<TirionReport | undefined> {
  try {
    const raw = JSON.parse(await readFile(file, "utf8")) as {
      outcome?: { status?: unknown };
      final_text?: unknown;
      error?: unknown;
    } | null;
    return {
      outcome: text(raw?.outcome?.status),
      finalText: text(raw?.final_text),
      error: text(raw?.error),
    };
  } catch {
    // Missing or cut short: Tirion was stopped before it could finish writing.
    return undefined;
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
