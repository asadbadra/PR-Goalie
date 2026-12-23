In the PR-Goalie repository, stay on branch feat/morning-report (pull
request 23) and run git pull first. Save this prompt as
docs/tasks/22-night-two-fixes.md. Work through the parts in order and
push after each. If you run short of usage, stop after a finished part
and say what is left. Do not edit README.md: list at the end what the
README should say differently, and I will write it.

Part 1: two fixes made by hand during the night of 22 Dec. The patch is
at ~/projects/night-fixes.patch (outside the repository). Apply it, then
make it right:
- src/tools/sonar.ts and src/workflow/crew-steps.ts: SonarQube keeps
  naming the earlier commit when a new push changes no file, so the wait
  accepts an analysis of a commit with the same tree. Add tests: same
  tree accepted, different tree not accepted, a failing comparison counts
  as different, the comparison is asked once per commit.
- src/tools/github.ts: an operation that fails with a momentary GitHub or
  network error is tried again after 10, 30 and 90 seconds. Make the
  waiting injectable so tests do not really wait, fix the two tests that
  now time out (tests/tools/github.test.ts "names the operation and the
  pull request when gh itself fails" and tests/night/night.test.ts
  "reports a pull request it cannot process, and goes on"), and add
  tests: retried and succeeds, gives up after three, an error that is not
  momentary is not retried. Log each retry as a note.

Part 2: the night and the clock.
- The deadline after a sleep: last night the laptop slept past the
  night's end, and after waking the night went on writing heartbeats for
  hours, because its waiting timer does not count the time asleep. The
  night must compare the wall clock with its deadline at least once a
  minute (at every heartbeat is fine) and end properly when it has
  passed: final report, merge-order advice, finished state. Test it with
  a clock that jumps forward.
- The hourly repair limit: last night 10 pull requests were set aside
  with "repair budget used" when only 23 of the night's 60 runs were
  spent, because the limit per hour was reached, and the night then sat
  idle. When only the hourly limit stands in the way and the night has
  time left, the pull request waits: it goes to the back of the queue,
  the night works on others, pauses when nothing else is left (log and
  dashboard say until when), and repairs it once a run is free. Only the
  limit for the night, or the night's end, sets it aside.

Part 3: the dashboard.
- A new status "Watching": the night is alive, every pull request has a
  verdict, and it is waiting for new commits. Pill, hero and bees at rest
  say so. "Working" is only for when something is in hand or queued.
- The morning report is ready as soon as the queue is empty, not at the
  deadline, and is written again if more work arrives. Its button never
  shows a time in UTC.
- Replace the "Run window" box and its countdown with queue progress:
  "68 of 90 done", then "All done · watching for changes". No six-hour
  label anywhere on the page.
- All times on the page are in the browser's local time.
- Deep links, so a view can be opened directly: the page reads
  #pr=<number> (selects that pull request in the PR Inspector, with its
  Receipt open), #report (opens the morning report) and #tab=activity or
  #tab=health (opens that tab), and updates the hash when the user does
  the same by hand.

Part 4, only if parts 1 to 3 are done: when the night's process dies,
npm start starts it again (up to 30 times, 20 seconds apart), stops when
it exits with 0, and says so in its output.

Rules as before: lint, tests and build pass; the SonarQube gate on pull
request 23 is green; your sandbox cannot open sockets, so say what you
could not try; one-line commits without AI attribution; push; update the
pull request's title and description to cover everything; do not merge.
