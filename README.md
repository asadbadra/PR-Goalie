# PR Goalie

Every night, PR Goalie sends a crew of AI agents through every open pull request in a target repository. For each one it merges in the latest main, runs the repo's own checks, reads the SonarQube Cloud result, has Tirion repair code where needed, and records a verdict with evidence. In the morning it writes a report; it never merges and never changes a PR author's branch.

## Install

Needs Node.js 22.18 or later.

```sh
npm ci
```

## Develop

```sh
npm run lint
npm test
npm run test:cov   # also writes coverage/lcov.info
npm run build
npm start -- --help  # runs the compiled build
```

## Run a night

```sh
npm run build
npm start -- --repo <owner/name> --workdir <folder> [--hours 6] [--max-prs N] [--tirion real|fake|off]
```

This works through the open pull requests of `--repo` and keeps watching for changes until the hours are over. It needs `git`, a signed-in `gh` and a signed-in `tirion`. Use a folder outside this repository for `--workdir`.

- **What it writes:** in `--repo` only, it pushes `nightshift/*` branches, opens draft pull requests from them, and adds one comment and one label to each pull request.
- **Results:** the log, the verdicts and `report.md` are in `runs/<date>/`.
- **Interrupted?** Run the same command again. It carries on where it stopped, while the night's hours last.
- **Dry runs:** `--tirion fake` uses a stand-in that repairs nothing, and `--tirion off` skips repairs. Both still push, comment and label.

Settings come from environment variables:

| Variable | Meaning |
|---|---|
| `SONAR_PROJECT_KEY` | The repository's project on SonarQube Cloud. Required. |
| `SONAR_TOKEN` | Needed only when that project is private. |
| `OMEGA_MODEL` | The agents' model as `vendor:model`, with that vendor's key, such as `ANTHROPIC_API_KEY`. Without it, plain rules take the agents' place. |
| `MAX_TIRION_RUNS_PER_HOUR` | Default 4. |
| `MAX_TIRION_RUNS_PER_NIGHT` | Default 20. |
| `MAX_MODEL_CALLS` | Per night. Default 1500. |

## Watch the night live

Start the night in one terminal. In another, from the same folder, run:

```sh
npm run dashboard -- [--run runs/<night>] [--port 4317] [--hours 6]
```

Then open the address it prints, `http://127.0.0.1:4317`. It reads the night's files and nothing else: it changes nothing, and runs no `gh`, `git`, Tirion or model. It listens on your own machine only, and works offline. Without `--run` it shows the newest night under `runs/`. `--hours` is the night's length, for the countdown; use the same value as the night.

- **Top bar:** the repository, the status (running, paused, finished, stopped, or stale when no heartbeat came for over 3 minutes), the time left and the last heartbeat. A banner appears when the night is paused, stale, stopped or finished, or was resumed.
- **Setup:** `gh`, `tirion`, the model settings and `SONAR_PROJECT_KEY`, checked in the dashboard's own environment. It opens by itself when something is missing.
- **The crew:** the Diagnoser, Fixer (Tirion), Reviewer and Reporter, with what each is doing and its last action. A dot travels between two cards when work is handed over.
- **In hand:** the pull request being worked on, and its eight steps: done, current, failed or skipped.
- **The queue:** the pull requests by verdict. **Pull requests** lists each one and can be filtered.
- **Needs your help:** what is blocked (repairs paused, repair budget used, failed Tirion runs, vetoes) and the pull requests that need a person, with links.
- **What the crew learned, Budgets and Live log:** the stored lessons, the Tirion and model budgets, and the end of the log.

## The Guard's hard rules

After a repair passes the checks, and before the Reviewer agent sees it, plain code compares the branch before and after the repair. It refuses the repair, and sets the pull request aside for you, when:

- a test file was deleted;
- a test file has fewer test cases than before;
- a test was skipped or made the only one (`.skip`, `.only`, `xit`, `xdescribe` and the like);
- a test file has fewer assertions than before;
- a comment that switches a check off was added (`eslint-disable`, `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `NOSONAR`, `istanbul ignore`, `c8 ignore` and the like);
- a check's configuration or a CI workflow changed (`nightshift.yml`, lint, type-check and test configuration, SonarQube settings, `.github/workflows/`);
- the scripts of `package.json` changed.

A resolution of conflicts with main is held to the same rules, against the pull request's own head. The rules are in `src/workflow/guard.ts`.

## The crew

The Diagnoser, the Reviewer and the Reporter are agents on the Omega framework. The Fixer is Tirion, and it alone edits code.

- **Tools:** the Diagnoser investigates a red pull request. It can read files, search, list files, look at the diff, run a failing check again and recall lessons. It cannot write, use the network or open files that may hold secrets.
- **Handoffs:** the Diagnoser hands a pull request to the Fixer or to a human. The Reviewer approves a repair, hands it to a human, or sends it back to the Fixer once. Plain code has the last word on every handoff, and the log says so when it overrules one.
- **Memory:** the crew stores a short lesson after a repair that worked, was given up or was vetoed. Later diagnoses and repairs of the same check or SonarQube rule get up to three of them as hints.

## AI tools used

- **Tirion**: main coding tool
- **Claude Code**: planning and review
