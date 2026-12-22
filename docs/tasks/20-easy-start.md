On branch feat/live-dashboard (pull request 22). Goal: a new user can go
from a fresh clone to a running night with three commands. Read the
README's "Install" and "Run a night" sections and src/dashboard/setup.ts
first. Save this prompt as docs/tasks/20-easy-start.md.

1. npm run setup: a command that goes through the same checklist as
   src/dashboard/setup.ts (reuse it; extend it where needed), prints each
   item as ok or missing with one line on how to fix it, asks for the
   values that are missing (repository, SonarQube keys, model and its
   key), and writes them to .env. It never prints a key back, never
   overwrites a value without asking, and .env stays in .gitignore.
   With --check it only reports and exits non-zero if the night cannot
   start.
2. One start command: npm start -- --repo owner/name starts the night
   and the dashboard together, prints the dashboard link, and stops the
   dashboard when the night ends or is interrupted. The existing separate
   commands keep working.
3. Fallbacks, each stated in the log, the report and the dashboard's
   setup chips:
   - no SONAR_PROJECT_KEY: the gate steps are skipped and marked skipped,
     and a pull request is never called ready on gate grounds;
   - tirion not on PATH: no repairs are tried, and pull requests that
     need one go to needs-human with that reason.
   The night with everything set must behave exactly as before.
4. README: rewrite "Install" and "Run a night" as a quick start with the
   three commands, then a table of what each account or key is for and
   which are optional.

Tests for the setup logic, the fallbacks and the argument parsing. Your
sandbox cannot open sockets, so say what you could not try. Lint, tests
and build pass, the SonarQube gate stays green. Two or three one-line
commits, no AI attribution. Push; do not merge.
