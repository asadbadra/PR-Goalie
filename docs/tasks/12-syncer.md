# Task 12: Syncer

Branch: `feat/syncer`
Base: `feat/tirion-worker`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

Bring one pull request up to date with main on the crew's own branch, with Tirion resolving any conflicts.

## Build, in `src/workflow/sync.ts` and `src/tools/git.ts`

`syncPr({ repoUrl, workdir, pr, headSha, mainBranch, runTirion })` returns `{ status, branch, conflictedFiles, emptyAgainstMain, tirion? }`, where the status is `up-to-date`, `merged`, `resolved` or `unresolved`.

1. Keep one clone of the target repository in `workdir`, fetched at the start of each call. Check out the crew's branch `nightshift/pr-<n>`, created from the pull request's head commit, or reset to it when the branch already exists. The author's own branch is never changed.
2. Start from a clean state every time: abort any merge left in progress and discard uncommitted changes. This step runs again after a kill, so it must work from any leftover state.
3. Merge main with `git merge --no-commit --no-ff`.
   - Nothing to merge → `up-to-date`.
   - A clean merge → commit it → `merged`.
   - Conflicts → collect the conflicted files and hand them to Tirion through the passed-in `runTirion`, with a task that lists the files and says: resolve every conflict keeping the intent of both sides, do not change files that are not in conflict, do not commit.
4. After Tirion, accept the result only if no file has conflict markers left, `git diff --check` is clean, and no file outside the conflicted list was changed. Then commit the merge → `resolved`. Otherwise abort the merge → `unresolved`.
5. `emptyAgainstMain` is true when the branch has no differences from main after the merge.
6. The merge commit uses a fixed author name and email taken from options, with the message `chore: merge main into pr-<n>`.
7. `src/tools/git.ts` holds the small git helpers used here. Git is run with standard input closed and terminal prompts disabled.

## Tests, in `tests/workflow/`

Use local repositories created in temporary folders and a fake `runTirion`:
- already up to date;
- a clean merge;
- a conflict the fake resolves properly;
- a fake that leaves a conflict marker behind;
- a fake that edits a file outside the conflict;
- a fake that reports failure;
- a pull request that is empty against main;
- running the function twice in a row, and running it after leaving a merge half done.

## Done when

Lint, tests and build pass, and every case above is covered.
