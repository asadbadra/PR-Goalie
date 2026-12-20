# Task 01: project scaffold

Status: merged. Kept as a record.

Read `docs/context.md` first.

## Goal

Turn this nearly empty repository into a TypeScript project where `npm run lint`, `npm test` and `npm run build` all pass, with CI ready to run them and a SonarQube Cloud scan.

## Build

1. `package.json`: name `pr-goalie`, private, `"type": "module"`, `engines.node` set to `>=22.18`. Scripts:
   - `build`: compile with `tsc`
   - `lint`: ESLint over `src` and `tests`, failing on warnings
   - `test`: Vitest, single run
   - `test:cov`: Vitest with coverage, writing `coverage/lcov.info`
   - `start`: run the compiled entry point
2. Dependencies: `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`. Dev dependencies: TypeScript, Vitest with its v8 coverage package, ESLint with typescript-eslint, `@types/node`.
3. `tsconfig.json`: strict, ES modules, Node 22 target, output to `dist`.
4. ESLint flat config with the typescript-eslint recommended rules.
5. The folder layout from `docs/context.md`. Use a `.gitkeep` where a folder would otherwise be empty.
6. `src/types.ts` with exactly these shapes:

   ```ts
   export interface RepoProfile {
     install: string;
     checks: { name: string; command: string; timeoutSec: number }[];
     protectedPaths: string[];
     source: "detected" | "nightshift.yml";
   }

   export interface CheckResult {
     name: string;
     status: "pass" | "fail" | "timeout";
     durationSec: number;
     outputTail: string;
   }

   export interface PrResult {
     pr: number;
     verdict: "ready" | "repaired" | "needs-human" | "outdated";
     reason: string;
     checks: CheckResult[];
     startedAt: string;
     finishedAt: string;
   }
   ```
7. `src/index.ts`: a minimal entry point that prints the project name and version. Add one test for something real in it, so the test run is not empty.
8. `.gitignore`: `node_modules`, `dist`, `coverage`, `state`, `.env`, `.omega`.
9. `.env.example`: variable names only, no values: `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY`, `GITHUB_TOKEN`.
10. `sonar-project.properties` at the root:
    ```properties
    sonar.projectKey=REPLACE_WITH_PROJECT_KEY
    sonar.organization=REPLACE_WITH_ORGANIZATION
    sonar.sources=src
    sonar.tests=tests
    sonar.javascript.lcov.reportPaths=coverage/lcov.info
    ```
11. `.github/workflows/ci.yml`, running on pull requests and on pushes to main: checkout with `fetch-depth: 0`, set up Node 22, `npm ci`, lint, `npm run test:cov`, build, then `SonarSource/sonarqube-scan-action@v7` with `SONAR_TOKEN` taken from repository secrets.

## Limits

- Do not write any agent, queue or workflow logic. This task is structure only.
- Do not change `LICENSE`, `AGENTS.md`, `CONTRIBUTING.md` or anything under `docs/`.
- Replace the one-line `README.md` with a short one: what PR Goalie is (two or three sentences from `docs/context.md`), how to install, and how to run lint, tests and build. Add a section "AI tools used" listing Tirion as the main coding tool and Claude Code for planning and review.

## Done when

- `npm ci`, `npm run lint`, `npm test`, `npm run test:cov` and `npm run build` all succeed from a clean checkout.
- `coverage/lcov.info` exists after `npm run test:cov`.
- No package from the `@omega` scope appears in `package.json` or the lockfile.
