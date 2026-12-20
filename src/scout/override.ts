import { join } from "node:path";
import { parse } from "yaml";
import type { RepoProfile } from "../types.js";
import { defaultTimeoutSec } from "./detect.js";
import { isRecord, readIfExists } from "./files.js";

export const OVERRIDE_FILE = "nightshift.yml";

/** The owner's nightshift.yml cannot be used. `field` is null when the file as a whole is bad. */
export class OverrideError extends Error {
  readonly field: string | null;

  constructor(field: string | null, problem: string, options?: ErrorOptions) {
    super(`${OVERRIDE_FILE}: ${field === null ? "" : `${field} `}${problem}`, options);
    this.name = "OverrideError";
    this.field = field;
  }
}

/**
 * Reads the owner's nightshift.yml. Returns null when there is none, and only
 * the keys it sets otherwise. Throws OverrideError when the file is malformed.
 */
export async function loadOverride(repoPath: string): Promise<Partial<RepoProfile> | null> {
  const text = await readIfExists(join(repoPath, OVERRIDE_FILE));
  if (text === null) return null;

  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    throw new OverrideError(null, `is not valid YAML: ${(error as Error).message}`, {
      cause: error,
    });
  }
  // An empty or fully commented-out file sets nothing.
  if (data === null || data === undefined) return {};
  if (!isRecord(data)) throw new OverrideError(null, "must be a mapping of keys to values");
  rejectUnknownKeys(data, ["install", "checks", "protectedPaths"], "");

  const override: Partial<RepoProfile> = {};
  if ("install" in data) override.install = readString(data.install, "install");
  if ("checks" in data) override.checks = readList(data.checks, "checks", readCheck);
  if ("protectedPaths" in data) {
    override.protectedPaths = readList(data.protectedPaths, "protectedPaths", readString);
  }
  return override;
}

function readCheck(value: unknown, field: string): RepoProfile["checks"][number] {
  if (!isRecord(value)) throw new OverrideError(field, "must be a mapping with name and command");
  rejectUnknownKeys(value, ["name", "command", "timeoutSec"], `${field}.`);

  const name = readString(value.name, `${field}.name`);
  const command = readString(value.command, `${field}.command`);
  const timeoutSec = "timeoutSec" in value ? value.timeoutSec : defaultTimeoutSec(name);
  if (typeof timeoutSec !== "number" || !Number.isFinite(timeoutSec) || timeoutSec <= 0) {
    throw new OverrideError(`${field}.timeoutSec`, "must be a number of seconds above 0");
  }
  return { name, command, timeoutSec };
}

function readString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new OverrideError(field, "must be a non-empty string");
  }
  return value;
}

function readList<T>(
  value: unknown,
  field: string,
  readItem: (item: unknown, itemField: string) => T,
): T[] {
  if (!Array.isArray(value)) throw new OverrideError(field, "must be a list");
  return value.map((item: unknown, index) => readItem(item, `${field}[${index}]`));
}

// A misspelt key would otherwise be ignored and the owner's setting silently lost.
function rejectUnknownKeys(data: Record<string, unknown>, known: string[], prefix: string): void {
  const unknown = Object.keys(data).find((key) => !known.includes(key));
  if (unknown !== undefined) {
    throw new OverrideError(`${prefix}${unknown}`, `is not a known key (use ${known.join(", ")})`);
  }
}
