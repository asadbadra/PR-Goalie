import { join } from "node:path";
import { isRecord, readIfExists } from "../scout/files.js";
import { getProfile } from "../scout/profile.js";
import { saveProfile } from "../scout/store.js";
import { writeJsonAtomic } from "../state/atomic-file.js";
import { git } from "../tools/git.js";
import type { Redact } from "../tools/redact.js";
import type { RanCheck } from "../types.js";
import { type MainState, runAllChecks } from "../workflow/crew-context.js";
import { fetchBranches, openClone, startBranch } from "../workflow/sync.js";

export interface MainBranchOptions {
  repo: string;
  repoUrl: string;
  /** The crew's clone for main alone. */
  checkout: string;
  stateDir: string;
  redact: Redact;
}

// Never pushed: the crew's pushes name a commit and a nightshift/pr-<n> branch.
const LOCAL_BRANCH = "nightshift/main";

/** Puts the clone on `sha`, and has the Scout read there, on main, how the repository is checked. */
export async function scoutMain(
  sha: string,
  { repo, repoUrl, checkout, stateDir }: MainBranchOptions,
): Promise<Omit<MainState, "baseline">> {
  await openClone(repoUrl, checkout);
  await fetchBranches(checkout);
  await startBranch(checkout, LOCAL_BRANCH, sha);
  const head = await git(checkout, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const profile = await getProfile(checkout);
  await saveProfile(repo, profile, join(stateDir, "profiles"));
  return { sha, branch: head.replace(/^origin\//, ""), profile };
}

/** Runs the checks on main, or returns the saved results when this commit was already checked. */
export async function checkMain(
  { sha, profile }: Omit<MainState, "baseline">,
  { checkout, stateDir, redact }: MainBranchOptions,
): Promise<{ checks: RanCheck[]; reused: boolean }> {
  const file = join(stateDir, "baseline.json");
  const saved = await loadBaseline(file, sha);
  if (saved) return { checks: saved, reused: true };
  const checks = await runAllChecks(checkout, profile, redact);
  await writeJsonAtomic(file, { sha, checks });
  return { checks, reused: false };
}

async function loadBaseline(file: string, sha: string): Promise<RanCheck[] | undefined> {
  const text = await readIfExists(file);
  if (text === null) return undefined;
  try {
    const saved: unknown = JSON.parse(text);
    if (isRecord(saved) && saved.sha === sha && Array.isArray(saved.checks)) {
      return saved.checks as RanCheck[];
    }
  } catch {
    // Damaged from outside. The checks can simply run again.
  }
  return undefined;
}
