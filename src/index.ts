import { existsSync, readFileSync } from "node:fs";
import { onPath } from "./dashboard/setup.js";
import { pathToFileURL } from "node:url";
import { openNight } from "./night/night.js";
import { parseSettings, USAGE } from "./night/settings.js";
import { stopOnSignals } from "./night/signals.js";

/** Project name and version, as declared in package.json. */
export function banner(): string {
  // package.json is one level up from both src/ and dist/.
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { name: string; version: string };
  return `${manifest.name} ${manifest.version}`;
}

/** Looked for on PATH, never run. Without it the night makes no repairs. */
export const tirionOnPath = (): boolean => onPath({ env: process.env, fileExists: existsSync }, "tirion");

/** Runs one night, and returns the exit code. */
export async function main(args: string[]): Promise<number> {
  let settings;
  try {
    settings = parseSettings(args, process.env);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 1;
  }
  if (settings === "help") {
    console.log(`${banner()}\n\n${USAGE}`);
    return 0;
  }
  try {
    const night = await openNight(settings, { tirionAvailable: tirionOnPath() });
    stopOnSignals(night.stop);
    console.log(`${banner()}: working on ${settings.repo}, log and report in ${night.runDir}`);
    await night.run();
    return 0;
  } catch (error) {
    console.error(`The night could not run: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  process.exitCode = await main(process.argv.slice(2));
}
