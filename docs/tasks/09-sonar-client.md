# Task 09: reading SonarQube Cloud results

Branch: `feat/sonar-client`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

After the crew pushes a branch, SonarQube Cloud analyses its pull request on its own. This module waits for that analysis and reads the result.

## Build, in `src/tools/sonar.ts`

The base address is `https://sonarcloud.io`. The `fetch` function is passed in, so tests can replace it. When the environment variable `SONAR_TOKEN` is set, requests carry it as a bearer token; without it, requests are anonymous, which is enough for public projects.

1. `waitForAnalysis(projectKey, pr, headSha, options?)`
   - Polls `api/project_pull_requests/list?project=<key>` until the entry for this pull request reports a commit equal to `headSha`. That is how we know the analysis is of the code just pushed and not of an older push.
   - `options.pollSec` defaults to 15 and `options.timeoutSec` to 600. The sleep function is passed in for tests.
   - Returns `{ status: "analysed", analysisDate }`, or `{ status: "timeout" }`. A timeout is a returned value, not an exception.
2. `getGate(projectKey, pr)`
   - Reads `api/qualitygates/project_status?projectKey=<key>&pullRequest=<pr>`.
   - Returns `{ status: "passed" | "failed" | "none", failedConditions: { metric, actual, threshold }[] }`.
3. `getIssues(projectKey, pr)`
   - Reads `api/issues/search?componentKeys=<key>&pullRequest=<pr>`, following pages up to 500 issues.
   - Returns for each: rule, severity, file path (without the project key prefix), line, message.
4. `getHotspots(projectKey, pr)`
   - Reads `api/hotspots/search?projectKey=<key>&pullRequest=<pr>` and returns rule, file, line, message and status.
5. **Errors.** A 429 response is retried after a wait that doubles each time, up to five tries. Other failed responses and network errors produce an error that names the address and the status, never the token.

## Tests, in `tests/tools/`

Use a fake `fetch` and a fake sleep:
- the analysis appearing on the third poll;
- an older commit being reported first, then the right one;
- a timeout;
- a passed gate, a failed gate with two conditions, and a project with no gate result;
- issues across two pages;
- a 429 followed by success, and five 429s in a row;
- the token being sent when set and absent when not, and never appearing in an error message.

## Done when

Lint, tests and build pass, and every case above is covered.
