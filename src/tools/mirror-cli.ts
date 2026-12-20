import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { mirrorPrs, type MirrorOptions } from "./mirror.js";

const USAGE =
  "Usage: npm run mirror -- --source <owner/repo> --target <owner/repo> --workdir <path> [--limit <n>] [--execute]";

export function parseMirrorArgs(args: string[]): MirrorOptions {
  const { values } = parseArgs({
    args,
    options: {
      source: { type: "string" },
      target: { type: "string" },
      workdir: { type: "string" },
      limit: { type: "string" },
      execute: { type: "boolean", default: false },
    },
  });
  const { source, target, workdir, limit, execute } = values;
  if (!source || !target || !workdir) {
    throw new Error("--source, --target and --workdir are required");
  }
  if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) {
    throw new Error("--limit must be a whole number above 0");
  }
  return { source, target, workdir, execute, limit: limit === undefined ? undefined : Number(limit) };
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  try {
    await mirrorPrs(parseMirrorArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    console.error(USAGE);
    process.exitCode = 1;
  }
}
