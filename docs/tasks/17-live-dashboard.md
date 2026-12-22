# Task 17: live dashboard

Branch: `feat/live-dashboard`

Read `docs/context.md` and `docs/workflow.md` first.

## Part A: permission mode fix

In `src/tools/tirion.ts` the crew starts Tirion with `--prompt-permission-mode fail-on-ask`. In a real night this made 18 of 25 Tirion runs quit with `permission_fail`, so 16 merge conflicts were left unresolved. Change the value to `allow-and-record` and update the matching test. Do not add `--allow-network`.

Commit: `fix: let headless Tirion run ordinary commands`.

## Part B: live dashboard

### Goal

A small local web page that shows, while a night is running or after it has finished, what the crew is doing: which pull request is in hand, which agent is working, where things are blocked, and what needs a human. A person starts the night in one terminal, runs one command in another, and opens a browser.

### Hard rules

- Read-only. The dashboard never writes to `runs/` or `state/`, never calls `gh`, `git`, Tirion or a model, and never changes the night. It only reads the files the night already writes.
- No new runtime dependencies. Use `node:http` and `node:fs`. The page is plain HTML, CSS and JavaScript with no framework, no build step and no CDN links or web fonts: it must work offline.
- Listen on `127.0.0.1` only. Default port 4317, with `--port` to change it.
- Never show secrets. Pass every string through the redaction in `src/tools/redact.ts` before it leaves the server. Never send environment variable values to the page, only whether each one is set.
- All logic is in pure functions that take file contents and return data. The request handler is a function of (method, path) that returns `{ status, contentType, body }`. The `node:http` wiring is a few lines with no logic. No browser tests, and no test opens a port.

### Command

`npm run dashboard -- [--run <folder>] [--port <n>]`

Without `--run` it picks the newest folder under `runs/` in the current directory. If there is none it still starts and shows the setup panel with a "no night has run yet" message. It prints one line with the address to open.

### Data

`runs/<night>/night-shift.log`, `results.json`, `report.md` when it exists, and the night state under `state/nights/`.

### Server

- `GET /` the page; `GET /app.js`, `GET /app.css` static files; `GET /api/snapshot` one JSON document.
- Anything else: 404. Only GET is allowed.
- The page polls `/api/snapshot` every 2 seconds. The log is read again only when its size or modified time has changed.

### The snapshot

1. `night`: repository, Tirion mode, start time, deadline, time left, status (`running`, `paused`, `finished`, `stopped`, or `stale` when the last heartbeat is more than 3 minutes old), and whether it was resumed after a restart, with the pull request and step.
2. `counts`: queued, in progress, ready, repaired, needs-human, outdated, failed.
3. `current`: the pull request in hand, its title if known, its current step, how long that step has run, and the finished steps with their results. Steps: sync, check, publish, sonar, repair, republish, resonar, verdict.
4. `agents`: Diagnoser, Fixer (Tirion), Reviewer, Reporter, each with a state (idle, working, waiting, blocked), the pull request it is on, and its last action in one sentence from the log.
5. `handoffs`: the last 20, with from, to, pull request, reason and time.
6. `blocked`: what needs attention, newest first: repairs paused by Tirion's limit or sign-in (with when repairs start again), repair budget used, failed Tirion runs, and the Reviewer's vetoes.
7. `needsHuman`: every needs-human pull request with its reason and a link to GitHub.
8. `pulls`: every pull request with verdict, reason, minutes taken and link.
9. `lessons`: stored lessons, and which pull requests used an earlier one.
10. `budgets`: Tirion runs this hour and this night against their limits, and model calls against the limit.
11. `setup`: a checklist (ok, missing or unknown, with one line of help): `gh` and `tirion` found on PATH (by looking for the file), `OMEGA_MODEL` set, a model key set, `SONAR_PROJECT_KEY` set, `runs/` present.
12. `logTail`: the last 50 log lines, redacted.

### The page

One screen, dark by default. Top bar with repository, status pill, countdown and heartbeat age, and a banner when the night is paused, stale or finished. Setup panel (collapsed when everything is ok). Crew row of four agent cards, with a travelling dot on each handoff. Pipeline of eight steps. Queue progress bar split by verdict. "Needs your help" panel (blocked and needs-human). Pull request table filterable by verdict. Lessons. Three budget meters. Live log that follows unless scrolled up.

Animations are CSS only and honour `prefers-reduced-motion`. State is never shown by colour alone. Text from data is set with `textContent`, never `innerHTML`.

### Code layout

`src/dashboard/parse-log.ts`, `snapshot.ts`, `setup.ts`, `handler.ts`, `server.ts`, `main.ts` and `src/dashboard/public/index.html`, `app.css`, `app.js`. The build copies `public` into `dist`. Coverage leaves the page files out; SonarQube still analyses them.

### Tests

The log parser, the snapshot builder (running, paused, resumed and finished nights, an empty runs folder, a repaired pull request, a vetoed one, one with a failed Tirion run), the setup checks, and the handler (each route, 404, non-GET, redaction of a secret-looking string in the log). The fixture has the shape of a real log, without real repository or people's names.

### Documentation

README: a short "Watch the night live" section. `docs/workflow.md`: one paragraph saying the dashboard is read-only.

## Done when

Lint, tests and build pass, coverage stays at the current level, and `node dist/dashboard/main.js --help` prints the usage. The report says plainly that the server and the page were not tried in a browser.
