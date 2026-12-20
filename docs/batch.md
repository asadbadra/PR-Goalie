# Batch mode: several tasks, one pull request each, no stops

Use this when the human gives a list of briefs to do in one go. `docs/workflow.md` still applies to each task, with the changes below.

## What changes from the normal workflow

1. **No stop between tasks.** After step 7 of the workflow for one task (pull request open, checks waited for), do not wait for review. Go straight to the next brief in the list.
2. **Never merge.** Nothing is merged in batch mode. The human reviews all the pull requests together afterwards.
3. **One branch and one pull request per brief.** Never put two briefs in one branch.

## Which branch to start from

Each brief names its branch and may name a base:
- No base named: start from an up-to-date `main`.
- `Base: <branch>`: start from that branch (`git fetch`, then `git checkout -b <new> origin/<base>`). The pull request still targets `main`. Write `Depends on: <the base branch's pull request>` as the first line of its description, so it is merged in order.

Before starting each brief, run `git status`. The working folder must be clean. If it is not, commit what belongs to the brief just finished, and stop if anything else is there.

## When something goes wrong

- **A check fails:** follow step 7 of the workflow, up to three rounds. If it still fails, leave the pull request open, mark its title with `[needs help]`, write what is failing in a comment on it, and move on to the next brief.
- **A brief cannot be done** (missing dependency, unclear instruction, something outside the repository needed): do not guess. Skip it, note why, and move on.
- **A command is blocked** by the sandbox (`git push`, `gh`, `curl`): stop the whole batch and print the commands for the human. Pushing is needed for every task, so there is no point continuing.

## Limits that still hold

- Never push to `main`, never force-push, never merge.
- Never weaken a check to make it pass.
- Do only what each brief says. If you notice a problem in other code, mention it in the final report; do not fix it.

## Final report

When the list is finished, print one table and stop:

| Brief | Branch | Pull request | Local tests | ci | SonarQube | Notes |
|---|---|---|---|---|---|---|

Then list, per brief, anything you were unsure about or did differently from the brief. End with the line `Batch ready for review`.

## After the review

The human will pass on findings per pull request, or approve them. Fix findings on the branch they belong to. Merge only the pull requests the human approves, in the order given, with `gh pr merge <number> --squash --delete-branch`. After each merge, bring the remaining open branches up to date by merging `origin/main` into them (no force-push), and wait for their checks again.
