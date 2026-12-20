# How we work on PR Goalie

Two people, one week. These rules keep main working and keep our hackathon evidence clean.

## Branches

- `main` is always working. Nobody pushes to it directly.
- Every change goes on a branch and through a pull request.
- Branch names: `feat/<short-name>`, `fix/<short-name>`, `chore/<short-name>`, `docs/<short-name>`.
  Example: `feat/night-queue`.

## Commits

- One short line: `type: summary`. Types: `feat`, `fix`, `chore`, `docs`, `test`, `refactor`.
  Example: `feat: add night queue with atomic saves`.
- No AI co-author lines or "generated with" lines in commit messages.
- A commit holds a meaningful chunk of work. Don't commit one-line tweaks by themselves.

## Pull requests

- One task per PR. Small PRs get reviewed fast.
- Fill in the PR template, including the Tirion session id.
- Before asking for review, CI must be green: lint, tests and the SonarQube quality gate.
- The other person reviews and approves. Aim to review within 2 hours while you're awake.
- The author merges after approval, using **squash merge**, then deletes the branch.
- If main moved, update your branch before merging.

## Code is written with Tirion

- Tirion is our main coding tool. This is a hackathon rule.
- Start Tirion from the project folder.
- Put the Tirion session id in the PR description. Before the deadline we export these sessions as proof.
- If you use another AI tool for anything, add it to the "AI tools used" list in the README.

## Quality

- We use SonarQube Cloud's default quality gate and never change it.
- If the gate is red, fix the code or add tests. Never switch off a rule or exclude a file to get green.
- New code comes with tests.

## Never commit

- Keys, tokens or passwords. Use environment variables; `.env` is gitignored.
- Code, data or secrets from an employer.
- Research notes about anyone's workplace.

## Night runs

- Logs from night runs live in `runs/<date>/` and are committed through a PR like any other change.
- Never edit a run log by hand. Faked logs mean disqualification.
