import type { RepoProfile } from "../types.js";
import { detectProfile } from "./detect.js";
import { loadOverride } from "./override.js";

/** The detected profile, with each key set in the owner's nightshift.yml replacing the detected one. */
export async function getProfile(repoPath: string): Promise<RepoProfile> {
  const detected = await detectProfile(repoPath);
  const override = await loadOverride(repoPath);
  if (override === null || Object.keys(override).length === 0) return detected;
  return { ...detected, ...override, source: "nightshift.yml" };
}
