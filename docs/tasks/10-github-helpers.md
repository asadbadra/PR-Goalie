# Task 10: GitHub helpers

Branch: `feat/github-helpers`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

The few GitHub operations the crew needs on the target repository, each safe to run twice, because any step can be interrupted and run again.

## Build, in `src/tools/github.ts`

Everything goes through the `gh` command line tool. The function that runs it is passed in, so tests can replace it.

1. `listOpenPrs(repo)` returns number, title, head branch, head commit and base branch for each open pull request. It leaves out any whose head branch starts with `nightshift/`: those are the crew's own repair pull requests.
2. `getMainSha(repo)` returns the current commit of the default branch.
3. `upsertComment(repo, pr, marker, body)`: the crew's comment on a pull request carries a hidden marker, `<!-- pr-goalie:<marker> -->`. If a comment with that marker exists, it is edited; otherwise one is created. There is never more than one.
4. `setVerdictLabel(repo, pr, verdict)`: the labels are `nightshift:ready`, `nightshift:repaired`, `nightshift:needs-human` and `nightshift:outdated`. The pull request ends with exactly one of them: the others are removed. Labels are created in the repository when missing.
5. `openOrUpdateRepairPr(repo, { branch, base, title, body })`: if an open pull request from `branch` exists, its title and body are updated; otherwise a draft pull request is opened. Returns its number.
6. Every function returns a result or throws an error that names the operation and the pull request. Output from `gh` that is not the expected JSON is an error, not an empty result.

## Tests, in `tests/tools/`

Use a fake runner that records the commands it was given and returns canned output:
- the `nightshift/` filter;
- a comment created the first time and edited the second;
- a label set on a pull request that had a different crew label, and on one that had none;
- a missing label being created;
- a repair pull request opened the first time and updated the second;
- unexpected output from `gh`.

No test may call the real `gh`.

## Done when

Lint, tests and build pass, and every case above is covered.
