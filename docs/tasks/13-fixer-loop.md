# Task 13: Fixer loop

Branch: `feat/fixer-loop`
Base: `feat/tirion-worker`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

When a pull request's checks or SonarQube result are red, hand the evidence to Tirion, check the result, and try again a limited number of times. Give up honestly when it does not work.

## Build, in `src/workflow/fix.ts`

`repairLoop({ checkout, failures, sonarIssues, protectedPaths, runChecks, runTirion, maxAttempts, maxLinesChanged })` returns `{ status, attempts, finalChecks, stats }`, where the status is `repaired`, `gave-up` or `rejected`.

`runChecks` and `runTirion` are passed in. Do not import the Checker.

1. **The task for Tirion** is built from the evidence: each failing check with its command and the tail of its output, and each SonarQube issue with rule, file, line and message. It ends with fixed rules: fix the cause, do not delete or skip tests, do not change lint, type-check, test or CI configuration, do not change these protected paths (listed), do not commit, do not push.
2. **After each Tirion run**, look at what changed with git:
   - a protected path changed, a test file was deleted, or more lines were removed from test files than added → discard the changes and return `rejected`, with the reason;
   - more lines changed in total than `maxLinesChanged` (default 200) → discard and return `rejected`.
3. Then run `runChecks`. All green → commit the changes with the message `fix: repair pr-<n> (attempt <k>)` and return `repaired`.
4. Still red → keep the changes, and start the next attempt with the new failures. After `maxAttempts` (default 3), discard uncommitted changes and return `gave-up`, listing what still fails.
5. A Tirion run that reports a lost connection is retried once without counting as an attempt. One that failed or timed out counts as an attempt.
6. Each attempt is recorded: what was asked, Tirion's status and summary, files changed, and the check results after it.
7. `stats` holds files changed, lines added and removed, test files deleted, and lines added to and removed from test files. A test file is one under a `test`, `tests` or `__tests__` folder or named `*.test.*` or `*.spec.*`.

## Tests, in `tests/workflow/`

Use a temporary git repository, a fake `runTirion` that edits files, and a fake `runChecks`:
- fixed on the first attempt;
- fixed on the third;
- never fixed, checking the working folder is clean afterwards;
- a fake that deletes a test file;
- a fake that edits a protected path;
- a fake that changes more lines than allowed;
- a lost connection followed by success, counted as one attempt;
- the task text containing the failing command, its output tail and the SonarQube issue.

## Done when

Lint, tests and build pass, and every case above is covered.
