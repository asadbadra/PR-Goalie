# Task 02: Scout, the repo profile

Status: merged. Kept as a record.

Read `docs/context.md` first. The scaffold from task 01 must already be in place.

## Goal

Given the path to a checked-out target repository, produce a `RepoProfile` (see `src/types.ts`) that says how to install it and which checks to run. Different repositories use different tools, so the Scout works the commands out from the repository itself and lets the repository's owners override the result.

This task builds the deterministic part. A later task wraps it in an Omega agent for the cases the rules cannot decide.

## Build, in `src/scout/`

1. `detectProfile(repoPath): Promise<RepoProfile>`
   - **Package manager:** from the lockfile present (`pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, `package-lock.json` or none → npm), or from the `packageManager` field in `package.json` when there is one.
   - **Install command:** the clean-install form for that package manager (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`). With no lockfile, `npm install`.
   - **Checks:** from the `scripts` in `package.json`. Include, in this order when present: `lint`, a type check (`typecheck` or `type-check`), `test`, `build`. Each becomes `{ name, command, timeoutSec }`, where the command runs the script through the detected package manager.
   - **Default timeouts:** 600 seconds for `test`, 300 for the others.
   - **Scripts to leave out:** anything that watches, serves, deploys, publishes or releases, judged by script name.
   - **`protectedPaths`:** always `.github/`, plus any lockfile and any lint, type-check or test configuration file found at the root.
   - `source` is `"detected"`.
   - A repository with no `package.json` gets a profile with an empty `checks` list. It does not throw.
2. `loadOverride(repoPath): Promise<Partial<RepoProfile> | null>`
   - Reads an optional `nightshift.yml` at the repository root with the keys `install`, `checks` (a list of `name`, `command` and optional `timeoutSec`) and `protectedPaths`.
   - Validates the shape. A malformed file produces a clear error that names the bad field.
   - Returns `null` when the file does not exist.
3. `getProfile(repoPath): Promise<RepoProfile>`
   - Detects, then applies the override. A key present in the override replaces the detected value. When any override was applied, `source` is `"nightshift.yml"`.
4. `saveProfile` and `loadSavedProfile`
   - Store the profile as JSON under `state/profiles/`, written to a temporary file and then renamed, so a crash cannot leave a half-written file.

Add a YAML parsing dependency if you need one.

## Tests, in `tests/scout/`

Build small fixture repositories in temporary folders inside the tests. Cover:
- npm, pnpm and yarn repositories;
- a repository whose scripts include `test`, `lint`, `build`, `start` and `deploy`, checking that only the first three are kept, in the right order;
- no `package.json`;
- a valid `nightshift.yml` overriding one key, and one overriding all keys;
- a malformed `nightshift.yml`;
- save and load returning the same profile.

## Limits

- No network access and no running of the target repository's commands. This task only reads files.
- Do not change `src/types.ts`. If a shape looks wrong, say so in your report.

## Done when

`npm run lint` and `npm test` pass, and the new tests cover every case listed above.
