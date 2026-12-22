import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkChain, describeChain } from "./chain.js";

const USAGE = "Usage: npm run verify-log -- <run folder>, such as runs/2026-12-21";

/** Checks the chain of a night's log, prints the result, and returns the exit code. */
export function verifyLog(args: string[], print = console.log): number {
  const [folder] = args;
  if (folder === undefined || folder === "--help") {
    print(USAGE);
    return folder === undefined ? 1 : 0;
  }
  let text: string;
  try {
    text = readFileSync(join(folder, "night-shift.log"), "utf8");
  } catch {
    print(`There is no night-shift.log in ${folder}.`);
    return 1;
  }
  const check = checkChain(text);
  print(describeChain(check));
  return check.intact ? 0 : 1;
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  process.exitCode = verifyLog(process.argv.slice(2));
}
