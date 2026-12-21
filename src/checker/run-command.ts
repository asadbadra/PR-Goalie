import { spawn, spawnSync } from "node:child_process";
import type { CheckResult } from "../types.js";

export interface CommandOutcome {
  status: CheckResult["status"];
  /** Null when a signal ended the command, as on a timeout. */
  exitCode: number | null;
  durationSec: number;
  /** The last lines of standard output and standard error together. */
  outputTail: string;
}

const MAX_LINES = 80;
const MAX_CHARS = 8_000;
// The longest delay setTimeout accepts; a longer one would fire at once.
const MAX_DELAY_MS = 2 ** 31 - 1;
const DRAIN_MS = 1_000;
const SECRET_NAME = /TOKEN|SECRET|KEY|PASSWORD/i;

// Both outputs go into one pipe, because reading two would lose the order between them.
const MERGE_OUTPUT = 'exec /bin/sh -c "$1" 2>&1';

/** The current environment without anything named like a secret, for running a repository's code. */
export function commandEnv(): NodeJS.ProcessEnv {
  const safe = Object.entries(process.env).filter(([name]) => !SECRET_NAME.test(name));
  return { ...Object.fromEntries(safe), CI: "true" };
}

/**
 * Runs a shell command in `cwd` and reports what happened. Rejects only when the command cannot be
 * started. Nothing it started is left running, whether it finished or timed out.
 */
export function runCommand(
  command: string,
  cwd: string,
  timeoutSec: number,
): Promise<CommandOutcome> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const child = spawn("/bin/sh", ["-c", MERGE_OUTPUT, "sh", command], {
      cwd,
      env: commandEnv(),
      // Its own process group, so that the group can be stopped as one.
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });

    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      // Room for the final line break, which is dropped later.
      output = (output + chunk).slice(-(MAX_CHARS + 2));
    });

    let timedOut = false;
    const timeout = setTimeout(
      () => {
        timedOut = true;
        if (child.pid !== undefined) killTree(child.pid);
      },
      Math.min(timeoutSec * 1000, MAX_DELAY_MS),
    );
    let drain: NodeJS.Timeout | undefined;

    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(new Error(`Could not start "${command}" in ${cwd}: ${error.message}`, { cause: error }));
    });
    child.once("exit", () => {
      clearTimeout(timeout);
      // Background processes the command left behind.
      if (child.pid !== undefined) kill(-child.pid);
      // One that moved to another group could hold the pipe open for ever.
      drain = setTimeout(() => child.stdout.destroy(), DRAIN_MS);
    });
    child.once("close", (exitCode) => {
      clearTimeout(drain);
      const ownStatus = exitCode === 0 ? "pass" : "fail";
      resolve({
        status: timedOut ? "timeout" : ownStatus,
        exitCode,
        durationSec: Math.round(performance.now() - started) / 1000,
        outputTail: tailOf(output),
      });
    });
  });
}

function tailOf(output: string): string {
  const lines = output.replace(/\r?\n$/, "").split("\n");
  return lines.slice(-MAX_LINES).join("\n").slice(-MAX_CHARS);
}

/** Stops a process, its group, and any descendants that moved to a group of their own. */
function killTree(root: number): void {
  // Listed first: once a parent is gone, its children can no longer be traced to it.
  const descendants = listDescendants(root);
  kill(-root);
  descendants.forEach(kill);
}

/** Stops everything this program has started, for when it has to exit in the middle of its work. */
export function stopChildren(): void {
  listDescendants(process.pid).forEach(kill);
}

function listDescendants(root: number): number[] {
  const { stdout } = spawnSync("/bin/ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" });
  const children = new Map<number, number[]>();
  // Without ps there is no list, and stopping the group has to do.
  for (const line of (stdout ?? "").trim().split("\n")) {
    const [pid = 0, parent = 0] = line.trim().split(/\s+/).map(Number);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const found: number[] = [];
  const queue = [root];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const direct = children.get(next) ?? [];
    found.push(...direct);
    queue.push(...direct);
  }
  return found;
}

/** Kills a process, or a whole group when `pid` is negative. */
function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}
