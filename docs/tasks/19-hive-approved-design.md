# Task 19: the approved hive design

Branch: `feat/live-dashboard` (pull request 22). Stay on this branch.

The human has rejected the look of the current dashboard page and approved a final design in `docs/design/hive-approved.html`; commit it. Rebuild the page to match it. The server, handler, snapshot and the features from task 18 stay; only the page and what the page needs change.

## Part 1: fix the SonarQube gate first

Pull request 22 fails the gate on `new_reliability_rating`. Fix all four:

- `src/workflow/guard.ts` line 28: the regular expression has super-linear runtime. Rewrite it so it cannot backtrack badly, or use plain string checks. Keep the tests passing and add one with a very long input line.
- `src/dashboard/public/app.js` line 365: a promise is neither awaited nor caught.
- `src/dashboard/public/index.html` line 67: `tabindex` on a non-interactive element.
- `src/dashboard/snapshot.ts` line 125: use `Number.NaN`.

Commit: `fix: clear the SonarQube findings on the dashboard and the Guard`.

## Part 2: rebuild the page from the approved design

Read `docs/design/hive-approved.html` fully before writing anything: its CSS variables, layout, class names, the stage drawing and the script. The result must look the same: the dark forest and honey-gold palette, type sizes, spacing, radii, the sticky app bar, hero row with the run-window bar, four KPI cards with the outcome bar, the agent workflow panel with the Queen strip and the curved pipeline of five bees, the PR Inspector, the honeycomb with filter and legend, the tabbed panel (Needs you, Activity, Health & Rules), footer and toast. Reuse its CSS as it is where possible. Do not redesign.

What must differ from the mock-up:

1. **Real data.** Everything comes from `/api/snapshot`, polled every 2 seconds. Nothing is hard-coded: not the repository name, dates, counts, hints, filter option counts, rule cards, the activity list or a pull request number. Extend `snapshot.ts` where the page needs a field, with tests.
2. **No demo controls.** Remove the step, handoff and reset buttons and the simulated stages. Keep the Motion switch; it starts off when `prefers-reduced-motion` is set, and its choice is kept in `localStorage`.
3. **Status pill.** It shows the status: Working, Paused (with the reason and until when), No sign of life (heartbeat older than 3 minutes), Finished, or No night yet, each with a word and a colour. The hero title and subtitle change with the status.
4. **Bee pictures.** Extract the six base64 PNG images into `src/dashboard/public/bees/queen.png`, `scout.png`, `nurse.png`, `builder.png`, `guard.png` and `dancer.png`, serve them from the handler (`GET /bees/<name>.png`, only those six names), reference them by URL, and have the build copy them. No base64 images in `app.js`.
5. **Safety.** Snapshot text never goes into `innerHTML`. Build nodes with `createElement` and `textContent`, and SVG with `createElementNS`. Fixed markup with no data may stay as HTML.
6. **Agent workflow panel.** The five bees on the curve are Scout, Nurse, Builder, Guard and Dancer, with the Queen in the strip above, named from `src/dashboard/hive.ts` (bee name first, role second). The working bee has the pulsing ring and bobs. The travelling pill carries the number of the pull request in hand and flies along the segment of the latest handoff; it is hidden when nothing is in hand. The handoff bar shows the latest handoff's from, to and reason. Clicking a bee shows its last action in the caption line.
7. **PR Inspector.** It follows the pull request in hand until the user clicks a cell or a chip. It shows the title with a link to GitHub, the check chips from the real checks (with "flaky, failed x of y" where recorded), and the steps Fetch, Check, Publish, Gate, Repair, Recheck, Verdict in the step-track style, wrapping if needed. Below the note, a collapsed "Receipt" block with the commits, check results, gate result, the Guard's rule results and the Reviewer's decision.
8. **Honeycomb.** One cell per pull request in queue order, sized and wrapped as the mock-up does. Each cell is a button with a full `aria-label`. The filter and the KPI cards filter it.
9. **Tabs.** Needs you: one row per reason with the count and pull request chips (conflicts, quality gate, refused by a Guard rule, refused by the Reviewer, repair budget used, Builder run failed); rows with zero are dimmed. Activity: the last 20 events as sentences, newest first, plus when the Dancer's report is due or a link to it. Health & Rules: the three meters, chips for setup (what is missing, with one line of help), log intact or broken, restarts, then the lessons as rule cards, and the merge-order advice once the night has finished.
10. **Accessibility.** Tabs work with the arrow keys and have `aria-controls` and `tabpanel` roles. Focus is visible everywhere. The `--dim` colour passes 4.5:1 on the background.
11. The `requestAnimationFrame` loop stops when motion is off or the tab is hidden.
12. The layout holds from 1100 px upward and stays usable at 720 px.

Delete the old page's unused CSS and code. Delete `docs/design/hive-mockup.html`; keep only `hive-approved.html`.

## Part 3: documentation

Update the README's hive section to describe this page, with the six bees and their roles, and what each panel shows. In the README's list of AI tools, add the line "Dashboard design and bee artwork: <to be filled in by the human>".

## Rules

- Read-only dashboard, 127.0.0.1 only, no dependencies, no CDN, no web fonts, redaction on everything leaving the server: unchanged.
- The sandbox refuses network sockets: no server start and no browser tests. Test the snapshot, the handler (the image route, a wrong image name, path traversal) and any pure helper. Say plainly what could not be tried.
- Lint, tests and build pass after each part; coverage stays at or above its level; the SonarQube gate on the pull request ends green.
- One-line commit messages, no attribution lines, three or four commits, push after each part, do not merge, and update the pull request description.
