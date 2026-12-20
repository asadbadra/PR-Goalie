# Task 03: Checker

Read `docs/context.md` first. Tasks 01 and 02 must already be in place.

## Goal

Given a checked-out repository and its `RepoProfile`, run the install command and each check, and return what happened as evidence. The Checker never decides whether a PR is good. It reports.

## Build, in `src/checker/`

1. `runCommand(command, cwd, timeoutSec): Promise<CommandOutcome>`
   - Runs the command in a shell in `cwd`, with standard input closed, so a command that waits for input fails fast.
   - Captures standard output and standard error together, in order.
   - Enforces the timeout. On timeout it stops the whole process tree, not only the parent, and reports `timeout`.
   - Returns exit code, status (`pass`, `fail` or `timeout`), duration in seconds, and the tail of the output: the last 80 lines, capped at 8,000 characters.
   - Never throws for a failing or timed-out command. It throws only when the command cannot be started at all.
   - Sets `CI=true` in the command's environment. Does not pass through any variable whose name contains `TOKEN`, `SECRET`, `KEY` or `PASSWORD`.
2. `runChecks(repoPath, profile, options?): Promise<{ install: CheckResult; checks: CheckResult[] }>`
   - Runs the install command first. If it fails or times out, the checks are not run and `checks` is empty.
   - Runs every check even when an earlier one fails. The full picture is needed as evidence.
   - Results are in the same order as the profile's checks.
   - `options.onResult` is called after each command finishes, so the caller can log progress.
3. `allPassed(results): boolean`
   - True only when the install and every check passed.

## Tests, in `tests/checker/`

Use tiny shell commands, not real project builds:
- a command that exits 0, and one that exits 1;
- a command that sleeps past a 1-second timeout, including checking that no child process is left running;
- a command that prints 500 lines, checking that only the tail is kept;
- a command that reads from standard input, checking that it does not hang;
- an install failure, checking that no checks run;
- one failing check among three, checking that all three results are returned in order;
- an environment variable named `MY_SECRET_TOKEN` set in the test process, checking that the command cannot see it.

## Limits

- Do not parse test results or count tests. The exit code and output tail are the evidence.
- Do not retry failed commands. Retrying belongs to a later task.
- Do not change `src/types.ts`. `CommandOutcome` is local to this module.

## Done when

`npm run lint` and `npm test` pass, the whole test file runs in under 20 seconds, and no test leaves a process running.
