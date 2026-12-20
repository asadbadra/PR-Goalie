import { readFile } from "node:fs/promises";

/** The optional file, at a repository's root, where its owners override the detected profile. */
export const OVERRIDE_FILE = "nightshift.yml";

/** File contents, or null when the file does not exist. Other read errors are thrown. */
export async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
