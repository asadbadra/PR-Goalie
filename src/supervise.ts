import { spawn } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

/** Exit code of `start.ts` for a mistake in the arguments: starting again would fail the same way. */
export const USAGE_EXIT = 2;
export const MAX_RESTARTS = 30;
export const RESTART_DELAY_SEC = 20;

export interface Exit {
  code: number | null;
  signal: string | null;
}

export interface SuperviseDeps {
  /** Runs the night's process once, and says how it ended. */
  runOnce: () => Promise<Exit>;
  /** Waits this many seconds. Tests replace it. */
  wait?: (seconds: number) => Promise<unknown>;
  print?: (line: string) => void;
  /** True once this program itself was asked to stop: then nothing is started again. */
  isStopping?: () => boolean;
  maxRestarts?: number;
  delaySec?: number;
}

const describe = ({ code, signal }: Exit) => (signal ? `was stopped by ${signal}` : `exited with code ${code}`);

/**
 * Runs the night's process, and starts it again when it dies: up to 30 times, 20 seconds apart. It
 * stops when the process exits with 0, when this program was asked to stop, and for a mistake in the
 * arguments. Returns the exit code of the last run. The night carries on from where it stopped.
 */
export async function supervise(deps: SuperviseDeps): Promise<number> {
  const {
    runOnce,
    wait = (seconds) => delay(seconds * 1000),
    print = (line) => console.log(line),
    isStopping = () => false,
    maxRestarts = MAX_RESTARTS,
    delaySec = RESTART_DELAY_SEC,
  } = deps;
  for (let restarts = 0; ; restarts++) {
    const exit = await runOnce();
    const code = exit.code ?? 1;
    if (exit.code === 0) {
      if (restarts > 0) print(`The night finished (the process exited with 0, after ${restarts} restart${restarts === 1 ? "" : "s"}).`);
      return 0;
    }
    if (isStopping()) {
      print(`Stopped: the night's process ${describe(exit)}, and it is not started again.`);
      return code;
    }
    if (exit.code === USAGE_EXIT) return USAGE_EXIT;
    if (restarts >= maxRestarts) {
      print(`The night's process ${describe(exit)}. It was started again ${maxRestarts} times and is not started again: look at the log.`);
      return code;
    }
    print(
      `The night's process ${describe(exit)}. Starting it again in ${delaySec} seconds (restart ${restarts + 1} of ${maxRestarts}); the night carries on where it stopped.`,
    );
    await wait(delaySec);
    if (isStopping()) return code;
  }
}

/** The real thing: the night's program as a child process that reads `.env`. */
function runChild(args: string[], onChild: (stop: (signal: NodeJS.Signals) => void) => void): Promise<Exit> {
  const startJs = fileURLToPath(new URL("./start.js", import.meta.url));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--env-file-if-exists=.env", startJs, ...args], { stdio: "inherit" });
    onChild((signal) => child.kill(signal));
    child.once("error", () => resolve({ code: 1, signal: null }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

export async function main(args: string[]): Promise<number> {
  let stopping = false;
  let stopChild: ((signal: NodeJS.Signals) => void) | undefined;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      stopping = true;
      // The night stops itself and writes its last report; this only passes the signal on.
      stopChild?.(signal);
    });
  }
  return supervise({
    runOnce: () => runChild(args, (stop) => (stopChild = stop)),
    isStopping: () => stopping,
  });
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  process.exitCode = await main(process.argv.slice(2));
}
