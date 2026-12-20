# Task 07: run log

Branch: `feat/run-log`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

A log a person can read to see what the crew did through a night, and to see that it ran without a pause.

## Build, in `src/log/run-log.ts`

1. `openRunLog(date, dir?)` appends to `runs/<YYYY-MM-DD>/night-shift.log`, creating the folder. Appending means a restart continues the same file.
2. One line per event, in this form:
   ```
   2026-12-21T23:14:07+05:30 pr=212 step=check result=pass lint=pass test=pass
   ```
   An ISO timestamp with the local offset, then `key=value` pairs. Values containing spaces are quoted. Lines never contain a line break.
3. Methods:
   - `event(fields)` for a step of a pull request;
   - `note(message)` for a line without a pull request;
   - `started({ queued })` for the first line of a run;
   - `resumed({ skipped, resuming })`, for example `resumed skipped=23 resuming_pr=144 resuming_step=check`;
   - `finished(counts)` for the last line.
4. **Heartbeat.** `startHeartbeat(getCounts, intervalMs)` writes a line such as `heartbeat done=12 pending=70 failed=1` on an interval, 5 minutes by default, and returns a function that stops it. The timer must not keep the process alive after the run ends.
5. Each line is written and flushed immediately, so a kill loses at most the line being written.
6. Values of fields whose names contain `token`, `secret`, `key` or `password` are replaced with `***`.
7. Export a constant with the path for Omega's own trace file, `runs/<date>/trace.json`, for the caller to set as `OMEGA_TRACE_FILE`.

## Tests, in `tests/log/`

- the line format, including quoting and the removal of line breaks;
- appending to an existing file;
- the heartbeat, using fake timers;
- the masking of secret-named fields;
- that lines are on disk right after each call.

## Limits

No log rotation and no log levels.

## Done when

Lint, tests and build pass, and every case above is covered.
