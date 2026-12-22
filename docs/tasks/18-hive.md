# Task 18: the hive dashboard and trust checks

Branch: `feat/live-dashboard` (pull request 22). Stay on this branch.

The dashboard page is being replaced, and five features are being added to the night run. Work in the order below; each part is one commit.

DESIGN CHOICE (the human may edit this line): build layout A "The comb", but replace its bee list with layout B's row of rooms and its Queen bar.

## Naming: the hive

The product is now presented as a hive. This is display only: do not rename code, log fields, agent ids or files. Put the mapping in one module (`src/dashboard/hive.ts`) and use it everywhere the page or the report shows a name. Always show both names, bee first.

| Bee | Role | What it is |
|---|---|---|
| Queen | runs the night | the night run itself (plain code, no model) |
| Scout | fetch and check | the sync, check, publish and sonar steps |
| Nurse | Diagnoser | the Diagnoser agent |
| Builder | Fixer (Tirion) | the repair loop that calls Tirion |
| Guard | Reviewer | the hard rules of part 2 plus the Reviewer |
| Dancer | Reporter | the Reporter agent |

Words for the page: a pull request is a cell in the comb; ready is honey; repaired is "mended by the colony"; needs-human is "set aside for you"; lessons are "hive memory"; budgets are "stores". Be honest in the README that the Queen is fixed rules and the bees are the agents.

## Part 1: the page

`docs/design/hive-mockup.html` is the design reference; commit it. Match it closely: the same colours, hexagon shapes, spacing, type sizes, bee drawing and wording. It has three layouts behind a chooser; build the one named in DESIGN CHOICE as the real page and leave the mock-up file as it is.

Replace `src/dashboard/public/index.html`, `app.css` and `app.js`. Keep the server, handler and command. Extend the snapshot where the page needs more. Rules from task 17 still hold: read-only, no dependencies, no CDN, 127.0.0.1 only, redaction, `textContent` not `innerHTML`, logic in `snapshot.ts`.

The page shows, top to bottom:

1. Headline: one sentence built from the counts, for example "77 of 90 pull requests are done. 61 are ready, 4 were repaired, and 12 need you." with the "need you" part highlighted. Different sentences for: no night yet, running, paused (say why and until when), stale (no sign of life for 3 minutes), finished. Beside it: status pill, time left, age of the last heartbeat.
2. The comb: one hexagon per pull request in queue order, 10 per row, odd rows offset. Each cell shows the number and a mark, never colour alone: check mark ready, plus repaired, exclamation needs you, dot in hand, blank waiting. The cell in hand pulses gently. A legend with counts. Cells are buttons: keyboard focusable, with a full aria-label.
3. In hand / selected: clicking a cell shows that pull request: title, link to GitHub, a row of seven small hexagons for its steps (Fetch, Check, Publish, Gate, Repair, Recheck, Verdict) with done, failed, current or skipped, the last handoff message, and its receipt (part 3). With nothing clicked it follows the pull request in hand.
4. The colony: the Queen bar, then the rooms Entrance (waiting count), Landing board (Scout), Nursery (Nurse), Workshop (Builder), Gate (Guard), each with its bee, a state word (Working, Waiting, Resting, Blocked) and one sentence on its last action. The working room is highlighted and its bee bobs. When a handoff happens a dot travels between the two rooms. The Dancer sits at the end with the time the report is due, and a link to report.md once it exists.
5. Set aside for you: grouped by reason with a big count per group and the pull request numbers as links: conflicts, quality gate, refused by the Guard (hard rule or Reviewer, said separately), repair budget used, Builder run failed. Also a banner at the very top of the page when repairs are paused or the night is stale.
6. Hive memory: lessons, and which pull requests used each one.
7. Stores and health: chips for setup complete (or what is missing, with one line of help each), log intact (part 6), restarts and what was resumed; meters for Builder runs, model calls and time used.
8. Merge order (part 5), once the night has finished.
9. Live log: collapsed by default, last 50 lines.

Light theme only. CSS animations only, slow and small, and none when `prefers-reduced-motion` is set. Must look right from 1100 px wide upward and stay usable at 800 px.

## Part 2: the Guard's hard rules (anti-cheat)

After the Builder's repair passes the checks and before the Reviewer agent is asked, plain code compares the branch before and after the repair and refuses the repair if any of these is true:

- a test file was deleted;
- an existing test file has fewer test cases than before (count `it()`, `test()` and their variants), or gained `.skip`, `.only`, `xit`, `xdescribe` or similar;
- an existing test file has fewer assertions than before;
- a comment that switches a check off was added: `eslint-disable`, `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `NOSONAR`, `istanbul ignore`, `c8 ignore`;
- `nightshift.yml`, a lint or test configuration file, a SonarQube settings file, a CI workflow, or the scripts section of `package.json` changed.

For a conflict repair the comparison base is the pull request's own head, so keeping both sides' tests is allowed. A refusal gives the verdict needs-human with the reason "the Guard's rule refused the repair: <rule>", writes a log line (`step=guard result=refused rule=...`), stores a lesson, and does not call the Reviewer. Rules live in one module, each a pure function with tests for a pass and a refusal. Make the list of rules visible in the README.

## Part 3: a receipt for every verdict

For every pull request write `runs/<night>/receipts/pr-<n>.json` and `.md` holding: the head commit as found, the commit after syncing with main, the commit after repair if any; each check with its command, exit code, duration and the last 20 lines of output; the SonarQube status with the commit it analysed; the diagnosis; the repair's diff stat; the Guard's rule results; the Reviewer's decision and reason; lessons used; start and end times. Redact everything. The verdict comment on the pull request gains a short collapsed "Receipt" section with the commits, the check results and the gate result. The page shows the receipt for the selected cell. Old runs without receipts must still load.

## Part 4: flaky or real

When a check fails, run that check again before diagnosing: up to `CHECK_RERUNS` more times (default 2, 0 switches it off). If any rerun passes, record the check as flaky with "failed x of y runs", do not call the Nurse or the Builder, continue as if it passed, and add the note to the verdict comment, the receipt, the report and the page. If every run fails, carry on as today. Reruns respect the check's timeout and the night's deadline.

## Part 5: merge-order advice

When the queue is finished, before the report is written, look at the pull requests whose verdict is ready or repaired. Find pairs that change the same file. For those pairs only, test locally whether they conflict with each other using `git merge-tree` on the synced commits (no checkout, no push). Cap the work at 300 pairs and 10 minutes, and say so if the cap was hit. Write `merge-order.json` and add a section to `report.md` and the page: how many can merge in any order, the groups that conflict with each other, and a suggested order (the pull request that conflicts with the fewest others first). This is advice only; the crew never merges.

## Part 6: a log that cannot be edited quietly

Every line of `night-shift.log` ends with `chain=<12 hex characters>`: the first 12 characters of SHA-256 over the previous line's chain value plus this line's text without its own chain field. The first line uses a fixed start value. After a restart the chain continues from the last complete line. Add `npm run verify-log -- <run folder>`, which prints "intact, N lines" or the number of the first line that does not match, and exits non-zero in that case. The dashboard's log parser must accept lines with and without the field. The page shows "Log intact" or a warning.

## Part 7: small fixes

- The repair task given to Tirion must say: do not run npm install or any command that needs the network, and do not run browser tests; the crew runs the checks afterwards.
- README: replace the dashboard section with the hive, with the name table, and list the Guard's rules, receipts, flaky reruns, merge-order advice and verify-log, each in two or three lines.

## Rules for the whole task

- Read the existing code in `src/night` and `src/workflow` before changing it. Keep every existing step checkpointed; new work inside a step must be safe to run twice after a restart.
- New settings go through `src/night/settings.ts` with defaults and tests.
- `npm run lint`, `npm test` and `npm run build` pass after every part. Coverage stays at or above its current level. No new runtime dependencies.
- The sandbox refuses network sockets: do not start the server and do not write browser tests. Say plainly at the end what could not be tried.
- Fixtures must not contain real repository or people's names.
- One-line commit messages, no co-author or AI attribution lines. About seven commits, one per part. Push the branch after each part. Do not merge. The pull request's title becomes "feat: the hive dashboard and trust checks", and its description covers everything on the branch.
- Near the usage limit: finish and push the current part, then stop and say which parts are left. Parts 2 and 1 matter most, then 3, 4, 6, 5.
