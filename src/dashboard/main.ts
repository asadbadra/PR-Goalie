import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createRedactor } from "../tools/redact.js";
import { handleRequest } from "./handler.js";
import { startServer } from "./server.js";
import { createSource, newestRun } from "./source.js";

export const USAGE = `Usage: npm run dashboard -- [--run <folder>] [--port <n>] [--hours <n>]

  --run <folder>   the night's folder under runs/ (default: the newest one)
  --port <n>       port to listen on, at 127.0.0.1 only (default 4317)
  --hours <n>      the night's length, for the countdown (default 6, as for the night)
  --help           show this text

The dashboard only reads the night's files. It changes nothing.`;

export interface DashboardArgs {
  run?: string;
  port: number;
  hours: number;
  help: boolean;
}

export function parseDashboardArgs(args: string[]): DashboardArgs {
  const { values } = parseArgs({
    args,
    options: {
      run: { type: "string" },
      port: { type: "string", default: "4317" },
      hours: { type: "string", default: "6" },
      help: { type: "boolean", default: false },
    },
  });
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port < 1 || port > 65_535) {
    throw new Error("--port must be a number from 1 to 65535");
  }
  const hours = Number(values.hours);
  if (!/^\d+(\.\d+)?$/.test(values.hours) || hours <= 0) {
    throw new Error("--hours must be a number above 0");
  }
  return { run: values.run, port, hours, help: values.help };
}

/** Starts the dashboard, and returns an exit code only when it cannot start. */
export async function main(args: string[]): Promise<number | undefined> {
  let options: DashboardArgs;
  try {
    options = parseDashboardArgs(args);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const runsDir = resolve("runs");
  const runDir = options.run === undefined ? await newestRun(runsDir) : resolve(options.run);
  const publicDir = new URL("./public/", import.meta.url);
  const snapshot = createSource({
    runDir,
    runsDir,
    stateRoot: join(process.cwd(), "state"),
    hours: options.hours,
    env: process.env,
  });
  const redact = createRedactor(process.env);
  try {
    await startServer(options.port, (method, url) =>
      handleRequest(method, url, {
        snapshot,
        redact,
        readBee: (name) => {
          try {
            return readFileSync(fileURLToPath(new URL(`bees/${name}.png`, publicDir)));
          } catch {
            return undefined;
          }
        },
        readReport: () => {
          if (runDir === null) return undefined;
          try {
            return readFileSync(join(runDir, "report.md"), "utf8");
          } catch {
            return undefined;
          }
        },
        readPublic: (name) => {
          try {
            return readFileSync(fileURLToPath(new URL(name, publicDir)), "utf8");
          } catch {
            return undefined;
          }
        },
      }),
    );
  } catch (error) {
    console.error(`The dashboard could not start: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const where = runDir === null ? "no night has run yet" : runDir;
  console.log(`Dashboard for ${where}: open http://127.0.0.1:${options.port}`);
  return undefined;
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const code = await main(process.argv.slice(2));
  if (code !== undefined) process.exitCode = code;
}
