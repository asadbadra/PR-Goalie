import { join } from "node:path";
import { writeJsonAtomic } from "../state/atomic-file.js";
import { gitFiles, tryGit } from "../tools/git.js";

/** Advice on the order to merge the night's good pull requests in. The crew itself never merges. */
export interface MergeAdvice {
  /** The ready and repaired pull requests looked at. */
  prs: number[];
  /** Pairs that change the same file, and were tested. */
  pairsChecked: number;
  /** Why not every pair was tested, when the cap was hit. */
  capped: string | null;
  /** Pairs that conflict with each other. */
  conflicts: [number, number][];
  /** Pull requests that conflict with no other. */
  free: number[];
  /** Pull requests that conflict with each other, directly or through another. */
  groups: number[][];
  /** The one that conflicts with the fewest others first. */
  order: number[];
}

export interface MergeCandidate {
  pr: number;
  /** The commit to test: the repair when there is one, else the commit synced with main. */
  commit: string;
  files: string[];
}

export const MAX_PAIRS = 300;
export const MAX_MS = 10 * 60_000;

/** The pairs to test: only those that change a file in common. */
export function overlappingPairs(candidates: readonly MergeCandidate[]): [MergeCandidate, MergeCandidate][] {
  const pairs: [MergeCandidate, MergeCandidate][] = [];
  candidates.forEach((first, index) => {
    for (const second of candidates.slice(index + 1)) {
      if (first.files.some((file) => second.files.includes(file))) pairs.push([first, second]);
    }
  });
  return pairs;
}

/** The advice, from the pairs found to conflict. Pure. */
export function adviseMergeOrder(
  prs: readonly number[],
  conflicts: readonly [number, number][],
  pairsChecked: number,
  capped: string | null,
): MergeAdvice {
  const neighbours = new Map(prs.map((pr) => [pr, new Set<number>()]));
  for (const [a, b] of conflicts) {
    neighbours.get(a)?.add(b);
    neighbours.get(b)?.add(a);
  }
  const seen = new Set<number>();
  const groups: number[][] = [];
  for (const pr of prs) {
    if (seen.has(pr) || neighbours.get(pr)!.size === 0) continue;
    const group: number[] = [];
    for (const queue = [pr]; queue.length > 0; ) {
      const next = queue.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      group.push(next);
      queue.push(...neighbours.get(next)!);
    }
    groups.push(group.sort((a, b) => a - b));
  }
  const degree = (pr: number) => neighbours.get(pr)!.size;
  return {
    prs: [...prs],
    pairsChecked,
    capped,
    conflicts: conflicts.map(([a, b]): [number, number] => (a < b ? [a, b] : [b, a])),
    free: prs.filter((pr) => degree(pr) === 0),
    groups,
    order: [...prs].sort((a, b) => degree(a) - degree(b) || a - b),
  };
}

/** The advice as lines for the report and the page. */
export function describeMergeOrder(advice: MergeAdvice): { summary: string; groups: string[] } {
  const { prs, free, groups, capped } = advice;
  const anyOrder = `${free.length} of ${prs.length} can be merged in any order`;
  const summary = capped ? `${anyOrder}, as far as was tested: ${capped}.` : `${anyOrder}.`;
  return {
    summary,
    groups: groups.map((group) => `These conflict with each other: ${group.map((pr) => `#${pr}`).join(", ")}. Merge one, then bring the others up to date.`),
  };
}

export interface MergeOrderOptions {
  candidates: MergeCandidate[];
  /** The clone the commits are in. Nothing in it is changed: merge-tree only reads. */
  checkout: string;
  runDir: string;
  now?: () => number;
}

/** Tests the overlapping pairs with git merge-tree, writes merge-order.json, and returns the advice. */
export async function checkMergeOrder({ candidates, checkout, runDir, now = Date.now }: MergeOrderOptions): Promise<MergeAdvice> {
  const pairs = overlappingPairs(candidates);
  const until = now() + MAX_MS;
  const conflicts: [number, number][] = [];
  let checked = 0;
  let capped: string | null = pairs.length > MAX_PAIRS ? `only ${MAX_PAIRS} of ${pairs.length} pairs were tested` : null;
  for (const [a, b] of pairs.slice(0, MAX_PAIRS)) {
    if (now() > until) {
      capped = `the 10 minutes were up after ${checked} of ${pairs.length} pairs`;
      break;
    }
    // Exit code 1 means the two do not merge cleanly. Anything else that is not 0 tells nothing.
    const { code } = await tryGit(checkout, ["merge-tree", "--write-tree", "--name-only", a.commit, b.commit]);
    if (code === 1) conflicts.push([a.pr, b.pr]);
    checked += 1;
  }
  const advice = adviseMergeOrder(candidates.map(({ pr }) => pr), conflicts, checked, capped);
  await writeJsonAtomic(join(runDir, "merge-order.json"), advice);
  return advice;
}

/** The files a commit changes since it left `base`. */
export function changedSince(checkout: string, base: string, commit: string): Promise<string[]> {
  return gitFiles(checkout, ["diff", "--name-only", "-z", "--no-renames", `${base}...${commit}`]);
}
