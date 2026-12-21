# Task 15: The night run

Branch: `feat/night-run`

Needs tasks 13 and 14 merged. If `src/workflow/fix.ts` or `src/agents/` is missing on `main`, stop and say so.

Read `docs/context.md` and `docs/workflow.md` first, then every file under `src/`.

## Goal

One command that runs the whole crew on a target repository for hours with nobody watching, and can be killed and restarted without redoing work.

`npm start -- --repo <owner/name> --workdir <folder> [--hours 6] [--max-prs N] [--tirion real|fake|off]`

## The steps for one PR

Replace the stubs in `src/workflow/steps.ts` and extend the step list. Every step is saved as a checkpoint and must be safe to run twice.

1. **sync**: `syncPr` brings `main` into a copy of the PR on the branch `nightshift/pr-<n>`. Conflicts go to Tirion, as `syncPr` already does. A PR whose changes are already in `main` ends here as `outdated`.
2. **check**: `runChecks` with the Scout's profile.
3. **publish**: push `nightshift/pr-<n>` to the target repository and open or update the draft repair PR into `main` (`openOrUpdateRepairPr`), so SonarQube analyses it.
4. **sonar**: `waitForAnalysis`, then the gate, issues and hotspots. A timeout is recorded as "not analysed", never as a pass.
5. **repair**, only when a check or the gate is red: Diagnoser, then `repairLoop` when it says repairable, then Reviewer. A repaired branch goes through publish and sonar once more.
6. **verdict**: `judge` from `src/judge/rules.ts` with all the evidence, then the evidence comment (`upsertComment`) and the label (`setVerdictLabel`) on the mirrored PR.

Checks on `main` are run once at the start of the night and again when `main` moves, so the Diagnoser knows what was already broken.

## The night

In `src/night/`:
- **Start:** read the settings, run the Scout on the target, list the open PRs, fill the queue. PRs opened by the crew (`nightshift/*`) are skipped. On a restart, the existing queue and run folder are reused.
- **Watch:** when the queue is empty and time is left, look every 10 minutes for new PRs, PRs with new commits, and a new `main`, and queue what changed. Stop at `--hours`.
- **Budgets:** `maxTirionRunsPerHour` (default 4), `maxTirionRunsPerNight` (default 20), and the model call budget from task 14. A PR that needs a repair when the budget is used gets `needs-human` with the reason "repair budget used".
- **Tirion's usage limit:** when a Tirion run fails with a usage-limit or sign-in message, stop repairs for 30 minutes, log it, and carry on with everything else.
- **Log:** `openRunLog` with a heartbeat every minute, one line for every step, every handoff between agents, every Tirion run and every budget change. Times in UTC with the offset.
- **Report:** `writeReport` at the end, and a refreshed copy after every 10 PRs, at `runs/<date>/report.md`.
- **Stopping:** on SIGINT or SIGTERM, finish writing the current checkpoint and exit. One PR failing never stops the night.
- `--tirion fake` uses a stand-in that makes no change and reports failure; `--tirion off` skips repairs. Both are written into the log and the report's first line, so a dry run can never look like a real one.

## Safety, enforced in code

- The crew pushes only to the repository given by `--repo`, and only to branches named `nightshift/*`. Any other push is refused before git is called.
- It never merges, never closes a PR, never pushes to the author's branch, and never writes to any other repository.
- Text from PRs is cleaned with `cleanText` before it goes into a comment.
- No secrets in the log, the report or a comment.

## Tests, in `tests/night/`

Use temporary git repositories, a fake `gh`, a fake SonarQube and the fake Tirion. No network.
- a night of five PRs: one green, one outdated, one repaired, one that cannot be repaired, one whose check also fails on `main`; check the verdicts, comments, labels and report;
- killed after the publish step of the third PR, restarted: finished PRs are not touched again, the third continues at sonar;
- the repair budget used up;
- Tirion reporting a usage limit, and repairs starting again after the pause (with a fake clock);
- a push to a branch outside `nightshift/*` being refused;
- watch mode picking up a new commit on a PR;
- `--tirion fake` marked in the log and the report.

## Done when

Lint, tests and build pass, `npm start -- --help` prints the options, and the README has a short "Run a night" section with the command and the settings.
