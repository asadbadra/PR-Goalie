import { readFile } from "node:fs/promises";
import { writeJsonAtomic } from "../state/atomic-file.js";
import type { PrResult } from "../types.js";

/** Adds `result` to the night's results, replacing any earlier one for the same PR. */
export async function saveResult(file: string, result: PrResult): Promise<void> {
  const results = await loadResults(file);
  const index = results.findIndex((known) => known.pr === result.pr);
  if (index === -1) results.push(result);
  else results[index] = result;
  await writeJsonAtomic(file, results);
}

/** The saved results. An unreadable file is an error, so evidence is never silently overwritten. */
export async function loadResults(file: string): Promise<PrResult[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let results: unknown;
  try {
    results = JSON.parse(text);
  } catch {
    // Reported below, with the file's name.
  }
  if (!Array.isArray(results)) throw new Error(`${file} is not a valid results file.`);
  return results as PrResult[];
}
