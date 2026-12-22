In the PR-Goalie repository, start a new branch feat/morning-report from
the latest main. Save this prompt as docs/tasks/21-morning-report.md.

The morning report is hard to find: only a link to report.md in the
Activity tab. Add a report view to the dashboard, in the style of
docs/design/hive-approved.html (same colours, type, cards and chips).

1. A "Morning report" button in the app bar beside the status pill.
   While the night runs it is disabled and says when the report is due.
   When the night has finished and the report exists it turns gold.
2. The view opens as a full-width panel over the page (a dialog element,
   closable with Escape and a close button, focus returned to the
   button). It opens by itself once when the status first becomes
   Finished; remember that in sessionStorage so it does not reopen.
3. Content, all from /api/snapshot (extend snapshot.ts where needed; do
   not parse report.md in the browser):
   - headline with the night's date, repository and the three numbers:
     reviewed, ready to merge, need you;
   - Ready to merge: the pull requests, and the merge-order advice;
   - Repaired by the crew: one row per pull request with what was fixed
     and a link to its receipt in the PR Inspector;
   - Needs you: grouped by reason as in the Needs you tab, with links to
     GitHub;
   - What the crew learned: the lessons;
   - The night in numbers: start, end, duration, restarts, Tirion runs,
     model calls, flaky checks, log intact or broken, and any fallback
     that was in force;
   - a link "Open report.md" to the raw file.
   Empty sections say so in one line instead of disappearing.
4. Motion: sections fade in in turn and the headline numbers count up,
   only when Motion is on and prefers-reduced-motion is not set.
5. A night that is still running shows the same view marked "so far"
   when the button is pressed with Shift, for a preview. Keep it simple.

Rules as before: read-only, 127.0.0.1 only, no dependencies, no CDN, no
innerHTML with snapshot text, redaction on everything leaving the server.
Your sandbox cannot open sockets, so test the snapshot and pure helpers,
and say what you could not try. Lint, tests and build pass. Open a pull
request to main; make sure CI and the SonarQube gate are green. Two
one-line commits, no AI attribution. Do not merge.
