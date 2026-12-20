# PR Goalie: project context

Read this before any task. It is the shared background for everyone, human or agent, working in this repo.

## What this project is

PR Goalie is an entry for the WeMakeDevs Night Shift hackathon. Every night a crew of AI agents goes through every open pull request in a target repository. For each PR it:

1. brings the PR up to date with main,
2. runs the target repo's own checks (install, lint, tests, build),
3. reads the SonarQube Cloud result for the PR,
4. hands any needed code repair to Tirion, then checks again (at most 3 attempts),
5. records a verdict with evidence: `ready`, `repaired`, `needs-human` or `outdated`.

In the morning it writes a report. It never merges, never changes a PR author's branch, and never deletes or weakens a test to get a passing result.

## The pieces

| Piece | Job |
|---|---|
| Scout | Works out which commands a target repo uses for install, lint, test and build, and saves them as a repo profile. |
| Syncer | Merges main into a working copy of the PR. |
| Checker | Runs the profile's commands and collects the results as evidence. |
| Diagnoser | Classifies failures and decides whether a repair is worth trying. |
| Fixer | Calls Tirion in unattended mode to repair code. |
| Judge | Gives the verdict. |
| Reporter | Writes the morning report. |

The crew runs on the Omega framework (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`). Omega agents never edit code themselves; only Tirion does.

## What must always hold

- **Crash safety.** The program can be killed at any moment and restarted. Finished work is never redone, and the interrupted step runs again from its start. So every step must be safe to run twice.
- **Unattended.** A night run lasts 6 hours or more with no person involved. Nothing may wait for input.
- **Honest evidence.** Every verdict is backed by saved command output. Logs are never edited by hand.

## Technical conventions

- Node.js 22, TypeScript in strict mode, ES modules.
- Tests with Vitest. New code comes with tests. Tests must not need network access or real credentials.
- Lint with ESLint. Code must pass lint with no warnings.
- Small modules with one job each. Functions that can fail return a result value; they do not throw for expected failures such as a failing check or a timeout.
- No secrets in code or in the repo. Configuration comes from environment variables; `.env.example` lists the names only.
- Install Omega only from the `@future-agi` npm scope. Never install any package from the `@omega` scope: it belongs to someone unrelated. Omega's documentation imports `@omega/core`; in this repo that is `@future-agi/omega-core`.
- When using an Omega API, read the installed package's type definitions in `node_modules` to confirm names and signatures. Do not rely on memory.

## Folder layout

```
src/agents/     agent definitions
src/workflow/   the per-PR workflow
src/state/      night queue and checkpoints
src/tools/      helpers for git, GitHub, SonarQube and Tirion
src/scout/      repo profile detection
src/checker/    running a profile's checks
src/log/        run log
src/types.ts    shapes shared between modules
tests/          mirrors src/
runs/           logs from night runs (committed)
state/          queue and checkpoints (not committed)
docs/           context and task briefs
```

## Working rules for an agent in this repo

- Do the task in the brief and nothing more.
- Do not commit, push, create branches or open pull requests. The human does that after reviewing.
- When finished, run lint and tests, then report: what you built, which files changed, the test result, and anything you were unsure about.
