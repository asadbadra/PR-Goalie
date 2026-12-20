import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

/** A temporary folder holding the given root files, removed when the test ends. */
export async function makeRepo(files: Record<string, string> = {}): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "pr-goalie-"));
  onTestFinished(() => rm(path, { recursive: true, force: true }));
  for (const [name, contents] of Object.entries(files)) {
    await writeFile(join(path, name), contents);
  }
  return path;
}

/** A package.json with the named scripts, plus any extra fields. */
export function manifest(scripts: string[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    scripts: Object.fromEntries(scripts.map((name) => [name, `run-${name}`])),
    ...extra,
  });
}
