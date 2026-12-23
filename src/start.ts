import { pathToFileURL } from "node:url";
import { type Dashboard, parseDashboardArgs, startDashboard } from "./dashboard/main.js";
import { banner, tirionOnPath } from "./index.js";
import { openNight } from "./night/night.js";
import { USAGE_EXIT } from "./supervise.js";
import { parseSettings, type Settings, USAGE as NIGHT_USAGE } from "./night/settings.js";
import { stopOnSignals } from "./night/signals.js";

export const USAGE = `Usage: npm start -- --repo <owner/name> [--port <n>] [night options]

Starts the night and its dashboard together, and stops the dashboard when the night ends.
  --port <n>      the dashboard's port, at 127.0.0.1 only (default 4317)

The night's options:
${NIGHT_USAGE.split("\n").slice(2).join("\n")}`;

/** The dashboard's --port out of the arguments, and the rest for the night. */
export function splitStartArgs(args: string[]): { nightArgs: string[]; port: number } {
  const nightArgs: string[] = [];
  let port = "4317";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--port") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("--port needs a number");
      port = value;
      index++;
    } else if (arg.startsWith("--port=")) port = arg.slice("--port=".length);
    else nightArgs.push(arg);
  }
  return { nightArgs, port: parseDashboardArgs(["--port", port]).port };
}

export interface StartDeps {
  env?: Record<string, string | undefined>;
  openNight?: typeof openNight;
  startDashboard?: typeof startDashboard;
  onSignals?: (stop: (signal: string) => Promise<void>) => void;
  tirionAvailable?: boolean;
  print?: (line: string) => void;
  printError?: (line: string) => void;
}

/** Runs one night with its dashboard beside it, and returns the exit code. */
export async function main(args: string[], deps: StartDeps = {}): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line));
  const printError = deps.printError ?? ((line: string) => console.error(line));
  let settings: Settings | "help";
  let port: number;
  try {
    const split = splitStartArgs(args);
    port = split.port;
    settings = parseSettings(split.nightArgs, deps.env ?? process.env);
  } catch (error) {
    printError(`${messageOf(error)}\n\n${USAGE}`);
    // Not 1: starting again would fail the same way, and the supervisor knows it.
    return USAGE_EXIT;
  }
  if (settings === "help") {
    print(`${banner()}\n\n${USAGE}`);
    return 0;
  }

  let dashboard: Dashboard | undefined;
  const closeDashboard = async () => {
    await dashboard?.close();
  };
  try {
    const night = await (deps.openNight ?? openNight)(settings, {
      tirionAvailable: deps.tirionAvailable ?? tirionOnPath(),
    });
    try {
      dashboard = await (deps.startDashboard ?? startDashboard)({ runDir: night.runDir, port, hours: settings.hours });
      print(`Dashboard: ${dashboard.url}`);
    } catch (error) {
      // The night matters more than the page about it.
      printError(`The dashboard could not start, so the night runs without it: ${messageOf(error)}`);
    }
    (deps.onSignals ?? stopOnSignals)(async (signal) => {
      try {
        await night.stop(signal);
      } finally {
        await closeDashboard();
      }
    });
    print(`${banner()}: working on ${settings.repo}, log and report in ${night.runDir}`);
    await night.run();
    return 0;
  } catch (error) {
    printError(`The night could not run: ${messageOf(error)}`);
    return 1;
  } finally {
    await closeDashboard();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  process.exitCode = await main(process.argv.slice(2));
}
