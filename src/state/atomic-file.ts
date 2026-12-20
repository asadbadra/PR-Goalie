import { mkdir, open, rename } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Saves `value` as JSON so that a kill at any moment leaves either the old file or the new one, never
 * half of one. Calls for the same file must not overlap: they share one temporary file.
 */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  const handle = await open(temporary, "w");
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
    // On disk before the rename, so a power cut cannot leave the new name on an empty file.
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
}
