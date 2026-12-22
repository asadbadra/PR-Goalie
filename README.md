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
| `CHECK_RERUNS` | How often a failing check runs again before it is diagnosed. Default 2; 0 for never. |

## Watch the hive

Start the night in one terminal. In another, from the same folder, run:

```sh
npm run dashboard -- [--run runs/<night>] [--port 4317] [--hours 6]
```

Then open the address it prints, `http://127.0.0.1:4317`. It reads the night's files and nothing else: it changes nothing, and runs no `gh`, `git`, Tirion or model. It listens on your own machine only, and works offline. Without `--run` it shows the newest night under `runs/`. `--hours` is the night's length, for the countdown; use the same value as the night.

The page shows the crew as a hive, in a dark forest and honey-gold design (`docs/design/hive-approved.html`). It asks the server for a fresh snapshot every 2 seconds, so nothing on it is fixed in advance. The names are only for display: the code, the log and the agent ids keep the plain names. The Queen is fixed rules, not a model; the Nurse, the Guard's Reviewer and the Dancer are the model agents, and the Builder is Tirion. Each of the six bees has its own picture in `src/dashboard/public/bees/`.

| Bee | Role | What it is |
|---|---|---|
| Queen | runs the night | the night run itself: plain code, no model |
| Scout | fetch and check | the sync, check, publish and SonarQube steps |
| Nurse | Diagnoser | the Diagnoser agent |
| Builder | Fixer (Tirion) | the repair loop that calls Tirion |
| Guard | Reviewer | the hard rules below, then the Reviewer agent |
| Dancer | Reporter | the Reporter agent |

- **App bar:** the repository and a status pill with a word and a colour: Working, Paused (until when, and why), No sign of life (no heartbeat for over 3 minutes), Stopped, Finished or No night yet. The Motion switch turns the animations on or off; it starts off when your system asks for reduced motion, and the page remembers your choice.
- **Hero and run window:** how many pull requests are processed, who is working on which one and how many need your decision, changing with the status. Beside it, a bar from the start of the night to the report, with the time left.
- **KPI cards and outcome bar:** ready to merge, needs attention (with its two biggest reasons), in progress and queued. A click on a card filters the honeycomb. The bar under them shows the share of each outcome.
- **Agent workflow:** the Queen's strip with her last action and who is next, then the Scout, Nurse, Builder, Guard and Dancer on a curve. The bee at work has a pulsing ring and bobs; a pill with the number of the pull request in hand flies along the latest handoff. The bar underneath gives that handoff's from, to and reason. Click a bee to read its last action.
- **PR Inspector:** follows the pull request in hand until you click a cell or a chip. It shows the title with a link to GitHub, the checks (with "flaky, failed x of y" where a check was run again), the seven steps (Fetch, Check, Publish, Gate, Repair, Recheck, Verdict), the last handoff and a collapsed receipt.
- **Pull request hive:** one hexagonal cell per pull request, in queue order, each with a mark: ✓ ready, + repaired, ! needs you, ○ outdated, ● in progress, – queued. A filter and a legend with counts sit beside it.
- **Needs you:** one row per reason (conflicts, quality gate, refused by a Guard rule, refused by the Reviewer, repair budget used, Builder run failed), with the count and a chip for each pull request; empty reasons are dimmed.
- **Activity:** the last 20 events as sentences, newest first, and when the Dancer's report is due, or a link to it once it is written.
- **Health & Rules:** the Builder, model-call and time meters; chips for the setup (with what is missing and how to fix it), whether the log is intact and restarts; the lessons of the hive memory and where they were reused; and, once the night is over, the merge-order advice.

## Trust checks

- **Receipts:** every verdict gets `runs/<night>/receipts/pr-<n>.json` and `.md`: the commits, each check with its command, exit code and last lines of output, the SonarQube result and the commit it analysed, the diagnosis, the repair, the Guard's rules and the Reviewer's decision. The verdict comment carries a short version.
- **Flaky or real:** a failing check runs again up to `CHECK_RERUNS` times before anyone diagnoses it. If it passes once, it counts as passing and is noted as flaky ("failed 1 of 2 runs") in the comment, the receipt, the report and the page.
- **Merge-order advice:** when the queue is done, the good pull requests that change the same files are tested against each other with `git merge-tree`, which changes nothing. `merge-order.json`, the report and the page say which can merge in any order, which conflict, and an order to try. The crew never merges.
- **A log that shows changes:** every line of `night-shift.log` ends with `chain=`, a hash over the line and the one before it. `npm run verify-log -- runs/<night>` prints "intact" or the first line that was changed, and fails in that case.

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
- Dashboard design and bee artwork: <to be filled in by the human>
