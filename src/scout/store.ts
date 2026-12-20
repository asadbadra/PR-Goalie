import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RepoProfile } from "../types.js";
import { readIfExists } from "./files.js";

const PROFILES_DIR = join("state", "profiles");

/** Saves the profile of `repo` (such as "owner/name"), replacing any earlier one atomically. */
export async function saveProfile(
  repo: string,
  profile: RepoProfile,
  dir = PROFILES_DIR,
): Promise<void> {
  const path = profilePath(repo, dir);
  const temporary = `${path}.tmp`;
  await mkdir(dir, { recursive: true });
  await writeFile(temporary, `${JSON.stringify(profile, null, 2)}\n`, { flush: true });
  await rename(temporary, path);
}

/** The saved profile of `repo`, or null when none has been saved. */
export async function loadSavedProfile(
  repo: string,
  dir = PROFILES_DIR,
): Promise<RepoProfile | null> {
  const text = await readIfExists(profilePath(repo, dir));
  return text === null ? null : (JSON.parse(text) as RepoProfile);
}

// Encoding turns "/" into "%2F", so every repo is one file directly inside dir.
function profilePath(repo: string, dir: string): string {
  return join(dir, `${encodeURIComponent(repo)}.json`);
}
