# Workflow for every task

This is the routine for any task brief in `docs/tasks/`. Follow the steps in order. The human starts a task by naming a brief, and the routine stops twice for the human: at step 8 for review, and before any merge.

## 1. Prepare

1. Run `git status`. If there are uncommitted changes that are not part of this task, stop and report them.
2. Run `git checkout main` and `git pull --ff-only`.
3. Create the branch named at the top of the brief: `git checkout -b <branch>`.

Never work on `main`.

## 2. Build

Do what the brief says and nothing more. Read `docs/context.md` first.

## 3. Verify locally

Run all three, and fix what fails:

```
npm run lint
npm test
npm run build
```

If they cannot be made to pass, stop and report what is failing and what you tried.

## 4. Commit

1. Run `git branch --show-current`. If it prints `main`, stop.
2. Run `git status` and check that every changed file belongs to this task. Never add `.env`, anything under `state/`, or any key, token or password.
3. Commit with one short line in the form `type: summary`, for example `feat: add night queue with atomic saves`. No message body. No co-author lines and no "generated with" lines.
4. Use one to three commits for a task, each a meaningful chunk.

## 5. Push

```
git push -u origin <branch>
```

Never force-push. Never push to `main`.

## 6. Open the pull request

Use `gh pr create`. The title is the same style as a commit line. Fill in the repository's pull request template: what the change does, how to check it, and the Tirion session id of this session. Tick only the checklist items that are true.

## 7. Wait for the checks

Run `gh pr checks <number> --watch`. Two checks must pass: `ci` and `SonarCloud Code Analysis`.

If a check fails:
- For `ci`, read the failing step with `gh run view --log-failed`.
- For SonarQube, list the findings on the pull request:
  `curl -s "https://sonarcloud.io/api/issues/search?componentKeys=asadbadra_PR-Goalie&pullRequest=<number>"`
- Fix the cause on the same branch, verify locally, commit, push, and wait again.
- Never get a check to pass by weakening it: no disabled lint rules, no excluded files, no deleted or skipped tests, no changes to SonarQube settings.
- After three failed rounds, stop and report.

## 8. Stop for review

Do not merge. Report:
- the pull request number and link,
- what you built, in a few lines,
- the files changed,
- the local test result and the state of both checks,
- anything you were unsure about, or chose differently from the brief, and why.

End with the line `Ready for review: PR #<number>`.

## 9. After the review

- If the human passes on review findings, fix them on the same branch, then repeat steps 3 to 8.
- Only when the human says the review is approved, merge:
  ```
  gh pr merge <number> --squash --delete-branch
  git checkout main
  git pull --ff-only
  ```
  Then report that it is merged.

## If a command is blocked

`git push`, `gh` and `curl` need network access. If the sandbox blocks a command, or it asks for a permission you do not have, stop and print the exact commands for the human to run. Do not look for another way around the block.

## The dashboard is read-only

`npm run dashboard` shows a night live in a browser. It only reads the files of `runs/` and `state/`. It never writes to them, never calls `gh`, `git`, Tirion or a model, and never changes a night, so it is safe to run at any time, also while a night is going on.

## Never

- Merge without the human's approval in this session.
- Push to `main` or force-push.
- Change `LICENSE`, `AGENTS.md`, `CONTRIBUTING.md`, or `docs/workflow.md`, unless the brief says so.
- Work on more than one brief in one branch.
