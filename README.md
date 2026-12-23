# PR Goalie

Every night, PR Goalie sends a crew of AI agents through every open pull request in a target repository. For each one it merges in the latest main, runs the repo's own checks, reads the SonarQube Cloud result, has Tirion repair code where needed, and records a verdict with evidence. In the morning it writes a report; it never merges and never changes a PR author's branch.

![The hive dashboard after a night on 90 pull requests](docs/screenshots/hive.png)

## Quick start

You need three things, and nothing else is required:

- **Node.js** 22.18 or later, and `git`.
- **The GitHub CLI**, signed in with `gh auth login`.
- **A repository you may push to.** The crew pushes its own `nightshift/*` branches there, and comments on and labels the pull requests.

Tirion, SonarQube Cloud and a model key are optional. Each one you add switches on one more part of the crew; the table below says which.

```sh
git clone https://github.com/asadbadra/PR-Goalie.git
cd PR-Goalie
npm ci
npm run setup
npm start -- --repo <owner/name>
```

1. **Set up.** `npm run setup` checks what is installed and asks for what is missing.
2. **Start.** `npm start` starts the night and prints the dashboard's link, `http://127.0.0.1:4317`.
3. **Watch, or go to bed.** Keep the machine awake and on power. The night works through every open pull request and then watches for new commits until its hours are over.
4. **Read the morning report.** It opens on the dashboard when the night is over, and the gold "Morning report" button opens it as soon as every pull request has a verdict. Each pull request also has a comment and a label on GitHub.

- **`npm run setup`** goes through the checklist below, prints each item as ok or missing with how to fix it, and asks for what is missing: the repository, the SonarQube project and token, the model and its key. It writes them to `.env`, which is in `.gitignore`. Keys are typed without being shown and are never printed back, and a value already in `.env` is only replaced after you say yes. `npm run setup -- --check` only reports, and exits with 1 when the night cannot start.
- **`npm start`** builds, starts the night and its dashboard together, and prints the dashboard's link. If the night's process dies, it is started again after 20 seconds, up to 30 times, and carries on where it stopped. Ctrl+C stops it for good. With `PR_GOALIE_REPO` in `.env`, `--repo` can be left out.

| Account or key | What it is for | Needed? |
|---|---|---|
| GitHub, through `gh` | Reads the pull requests, pushes the crew's `nightshift/*` branches, comments and labels | Yes |
| `PR_GOALIE_REPO` | The repository, so that `npm start` needs no `--repo` | No: `--repo` does the same |
| Tirion, on PATH and signed in | Repairs code | No: without it no repair is tried, and pull requests that need one are set aside for you |
| `SONAR_PROJECT_KEY` | The repository's project on SonarQube Cloud, for the quality gate | No: without it the gate steps are skipped, and no pull request is called ready on gate grounds |
| `SONAR_TOKEN` | Reading a private SonarQube project | Only for a private project |
| `OMEGA_MODEL` and its vendor's key, such as `ANTHROPIC_API_KEY` | The Nurse, the Guard's Reviewer and the Dancer | No: without a model, plain rules take the agents' place. With one, its key is needed |

Each fallback is said in the log, at the top of the report and in every comment, and the dashboard shows it among its setup chips.

## What you see

**A pull request the crew repaired.** Click a cell of the honeycomb to see the pull request: its checks, the seven steps, who handed it to whom and why, and the receipt with the evidence.

![Pull request 33, repaired by the crew, with its receipt](docs/screenshots/pull-request.png)

**A pull request the crew refused to pass.** Here the checks were green after the repair, but the Guard's Reviewer saw that the repair had changed the test's data, and handed the pull request to a person.

![Pull request 63, where the Reviewer vetoed the repair](docs/screenshots/needs-you.png)

**The morning report.** What is ready to merge and in which order, what the crew repaired, what needs you grouped by reason, and what the crew learned. The same report is in `runs/<night>/report.md`.

![The morning report of the night of 22 December](docs/screenshots/morning-report.png)

## Develop

```sh
npm run lint
npm test
npm run test:cov   # also writes coverage/lcov.info
npm run build
npm start -- --help
```

## Run a night

```sh
npm start -- --repo <owner/name> [--port 4317] [--workdir <folder>] [--hours 6] [--max-prs N] [--tirion real|fake|off]
npm run start:once -- --repo <owner/name> [...]   # the same, without starting again when the process dies
npm run night -- --repo <owner/name> [...]   # the night alone, without the dashboard
npm run dashboard                            # the dashboard alone, for a night already running
```

This works through the open pull requests of `--repo` and keeps watching for changes until the hours are over. The clones go to `--workdir`, by default `~/pr-goalie-work/<owner>-<name>`; any folder you pick should be outside this repository. All three commands read `.env`; a variable already set in your shell wins over it.

- **What it writes:** in `--repo` only, it pushes `nightshift/*` branches, opens draft pull requests from them, and adds one comment and one label to each pull request.
- **Results:** the log, the verdicts and `report.md` are in `runs/<date>/`.
- **The report:** it is written as soon as every pull request has a verdict, again if more work arrives, and a last time when the night ends.
- **The night's end:** the night ends when the clock passes `--hours` after its start, also when the machine slept in between.
- **Interrupted?** `npm start` starts the night again by itself. After Ctrl+C or a reboot, run the same command again. Either way it carries on where it stopped, while the night's hours last.
- **Dry runs:** `--tirion fake` uses a stand-in that repairs nothing, and `--tirion off` skips repairs. Both still push, comment and label.

Besides the accounts and keys in the quick start, these settings come from `.env` or the environment:

| Variable | Meaning |
|---|---|
| `MAX_TIRION_RUNS_PER_HOUR` | Default 4. When it is reached, a pull request that needs a repair waits at the back of the queue until a run is free. |
| `MAX_TIRION_RUNS_PER_NIGHT` | Default 20. When it is used, pull requests that need a repair are set aside for you. |
| `MAX_MODEL_CALLS` | Per night. Default 1500. |
| `CHECK_RERUNS` | How often a failing check runs again before it is diagnosed. Default 2; 0 for never. |

## Watch the hive

Start the night in one terminal. In another, from the same folder, run:

```sh
npm run dashboard -- [--run runs/<night>] [--port 4317] [--hours 6]
```

Then open the address it prints, `http://127.0.0.1:4317`. It reads the night's files and nothing else: it changes nothing, and runs no `gh`, `git`, Tirion or model. It listens on your own machine only, and works offline. Without `--run` it shows the newest night under `runs/`. `--hours` is the night's length; use the same value as the night. Times on the page are in your own time zone.

The page shows the crew as a hive, in a dark forest and honey-gold design (`docs/design/hive-approved.html`). It asks the server for a fresh snapshot every 2 seconds, so nothing on it is fixed in advance. The names are only for display: the code, the log and the agent ids keep the plain names. The Queen is fixed rules, not a model; the Nurse, the Guard's Reviewer and the Dancer are the model agents, and the Builder is Tirion. Each of the six bees has its own picture in `src/dashboard/public/bees/`.

| Bee | Role | What it is |
|---|---|---|
| Queen | runs the night | the night run itself: plain code, no model |
| Scout | fetch and check | the sync, check, publish and SonarQube steps |
| Nurse | Diagnoser | the Diagnoser agent |
| Builder | Fixer (Tirion) | the repair loop that calls Tirion |
| Guard | Reviewer | the hard rules below, then the Reviewer agent |
| Dancer | Reporter | the Reporter agent |

- **App bar:** the repository and a status pill with a word and a colour: Working, Watching (every pull request has a verdict, and the night waits for new commits), Paused (until when, and why), No sign of life (no heartbeat for over 3 minutes), Stopped, Finished or No night yet. The Motion switch turns the animations on or off; it starts off when your system asks for reduced motion, and the page remembers your choice.
- **Morning report button:** gold as soon as the report is written. It opens the report as a view of its own; the report also opens by itself, once, when the night is over.
- **Hero and queue progress:** how many pull requests are processed, who is working on which one and how many need your decision, changing with the status. Beside it, a bar of how much of the queue is done.
- **KPI cards and outcome bar:** ready to merge, needs attention (with its two biggest reasons), in progress and queued. A click on a card filters the honeycomb. The bar under them shows the share of each outcome.
- **Agent workflow:** the Queen's strip with her last action and who is next, then the Scout, Nurse, Builder, Guard and Dancer on a curve. The bee at work has a pulsing ring and bobs; a pill with the number of the pull request in hand flies along the latest handoff. The bar underneath gives that handoff's from, to and reason. Click a bee to read its last action.
- **PR Inspector:** follows the pull request in hand until you click a cell or a chip. It shows the title with a link to GitHub, the checks (with "flaky, failed x of y" where a check was run again), the seven steps (Fetch, Check, Publish, Gate, Repair, Recheck, Verdict), the last handoff and a collapsed receipt.
- **Pull request hive:** one hexagonal cell per pull request, in queue order, each with a mark: ✓ ready, + repaired, ! needs you, ○ outdated, ● in progress, – queued. A filter and a legend with counts sit beside it.
- **Needs you:** one row per reason (conflicts, quality gate, refused by a Guard rule, refused by the Reviewer, repair budget used, Builder run failed), with the count and a chip for each pull request; empty reasons are dimmed.
- **Activity:** the last 20 events as sentences, newest first, and when the Dancer's report is due, or a link to it once it is written.
- **Links:** the address follows what you look at, so it can be copied: `#pr=33` opens a pull request with its receipt, `#report` the morning report, and `#tab=activity` or `#tab=health` a tab.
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

## Two real nights

Both nights worked on the 90 open pull requests of [asadbadra/papaparse-goalie-target](https://github.com/asadbadra/papaparse-goalie-target). Nothing in these folders was edited afterwards.

| Night | Folder | Unattended | Result |
|---|---|---|---|
| 21 December 2026 | `runs/2026-12-21-3` | 6 h 30 min, 19:32 to 02:02 UTC, with one kill and restart | 63 ready, 5 repaired, 22 for a human |
| 22 December 2026 | `runs/2026-12-22-3` | 3 h, 15:22 to 18:23 UTC | 63 ready, 5 repaired, 22 for a human |

- **The first night** is the six-hour run. It was killed at 19:50 UTC and started again: the log shows it carrying on with pull request 24 at its SonarQube step. It also showed a fault of ours: Tirion was started in a mode that stops at the first permission question, so 20 of 22 repairs ended there. That was fixed in pull request 22.
- **The second night** started from an empty queue, with the crew's lessons kept, and gave all 90 pull requests a verdict in 80 minutes. Repairs now ran to the end, so the trust checks had work to do: the Guard's rules refused five repairs (four added a comment that switches a lint check off, one removed lines from tests) and the Reviewer vetoed one. Ten pull requests were set aside when the limit of repairs per hour was reached; since then such pull requests wait for a free run. The laptop's lid was closed at 18:23 UTC, which ended the unattended stretch; the lines after that are from the next morning. Its log is chained: `npm run verify-log -- runs/2026-12-22-3` prints "intact".
- **Two fixes were made during the second night** and are in the code since, with tests: SonarQube names the earlier commit when a push changes no file, so an analysis of a commit with the same content is accepted, and a GitHub error that lasts a moment is tried again.
- **What the second night taught us** went into the code the next day: the night now ends by the clock after a sleep, the hourly limit waits, and the report is written as soon as the queue is empty.

Code quality of this repository: [SonarQube Cloud, asadbadra_PR-Goalie](https://sonarcloud.io/project/overview?id=asadbadra_PR-Goalie).

## Where the target's pull requests come from

The target is an unofficial copy of [mholt/PapaParse](https://github.com/mholt/PapaParse), and says so at the top of its README. Its 90 pull requests are copies of pull requests that were open in the original project, made with `npm run mirror` (`src/tools/mirror.ts`).

- **The original project is only read.** The tool lists and fetches; it refuses to run when source and target are the same repository.
- **Nobody is notified.** Mentions lose their `@`, references such as `#123` become `no. 123`, links to github.com become plain text, and closing keywords are removed.
- **Authors are credited** by name at the end of each copied pull request, which also says that it is a copy.
- **Conflicts are real.** Each copy is one commit on the merge base of the original pull request, so it conflicts with today's main exactly where the original does.

## When something goes wrong

| What happens | What the crew does |
|---|---|
| The night's process is killed or crashes | Every step is saved. `npm start` starts it again after 20 seconds, and it carries on at the same pull request and step. |
| The machine is switched off | Run the same command again. It carries on the same way, while the night's hours last. |
| The machine sleeps | Nothing runs while it sleeps, and the tool does not keep it awake: keep it on power with sleep switched off. A night whose end passed during the sleep ends properly on waking, with its report. |
| GitHub or the network is away for a moment | The operation is tried again after 10, 30 and 90 seconds. After that the pull request is set aside with the reason. |
| SonarQube does not answer within 10 minutes | The pull request is never called ready on a missing result. It is set aside for you. |
| Tirion hangs | A run stops itself after 15 minutes and is killed a minute later. |
| Tirion would ask a permission question | It runs without prompts: ordinary commands are allowed and recorded, the network is refused. |
| A repair makes the checks pass by weakening them | The Guard's rules refuse it, in plain code, before any model is asked. |
| The agents' model fails or its key is missing | Plain rules take the agents' place, and the report says for which pull requests. |
| Costs run away | Limits per night on Tirion runs and on model calls. A limit on Tirion runs per hour makes pull requests wait; it does not fail them. |
| Nobody is watching | The log has a heartbeat every minute, and the dashboard says "No sign of life" when it is three minutes old. |

## AI tools used

- **Tirion**: the main coding tool. It wrote the code from the briefs in `docs/tasks/`; its session is in `docs/tirion-sessions/`. During a night it is also the crew's Builder.
- **Omega**: the framework the Nurse, the Guard's Reviewer and the Dancer run on.
- **Gemini 3.5 Flash-Lite**: the model those agents used in both nights.
- **Claude Code**: planning, writing the briefs for Tirion, reviewing and merging its pull requests, and starting and watching the nights. It also made three small fixes by hand during the nights, which Tirion then finished with tests: the permission mode of headless Tirion, the SonarQube wait for a push that changes no file, and the retry of GitHub errors.
- **Gemini and ChatGPT**: the dashboard's design and the six bee pictures. Both made drafts, which were merged into the approved design in `docs/design/hive-approved.html`. Tirion built the page from it.
