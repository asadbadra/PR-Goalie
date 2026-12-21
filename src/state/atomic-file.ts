import { mkdir, open, rename } from "node:fs/promises";
import { dirname } from "node:path";

const unfinished = new Set<Promise<void>>();

/** Saves `value` as JSON, in the way of `writeTextAtomic`. */
export function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  return writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Saves `text` so that a kill at any moment leaves either the old file or the new one, never half of
 * one. Calls for the same file must not overlap: they share one temporary file.
 */
export async function writeTextAtomic(file: string, text: string): Promise<void> {
  const write = replaceFile(file, text);
  unfinished.add(write);
  try {
    await write;
  } finally {
    unfinished.delete(write);
  }
}

/** Resolves once no write is under way, for a program that is about to exit. */
export async function settleWrites(): Promise<void> {
  while (unfinished.size > 0) await Promise.allSettled(unfinished);
}

async function replaceFile(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  const handle = await open(temporary, "w");
  try {
    await handle.writeFile(text);
    // On disk before the rename, so a power cut cannot leave the new name on an empty file.
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
}
