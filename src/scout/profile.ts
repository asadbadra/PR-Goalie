import type { RepoProfile } from "../types.js";
import { detectProfile } from "./detect.js";
import { OVERRIDE_FILE } from "./files.js";
import { loadOverride } from "./override.js";

/**
 * The detected profile, with each key set in the owner's nightshift.yml replacing
 * the detected one. nightshift.yml itself stays protected whatever the override says.
 */
export async function getProfile(repoPath: string): Promise<RepoProfile> {
  const detected = await detectProfile(repoPath);
  const override = await loadOverride(repoPath);
  if (override === null || Object.keys(override).length === 0) return detected;
  const profile: RepoProfile = { ...detected, ...override, source: "nightshift.yml" };
  return { ...profile, protectedPaths: [...new Set([...profile.protectedPaths, OVERRIDE_FILE])] };
}
