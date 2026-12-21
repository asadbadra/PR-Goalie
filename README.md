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
| `MAX_MODEL_CALLS` | Per night. Default 400. |

## AI tools used

- **Tirion**: main coding tool
- **Claude Code**: planning and review
