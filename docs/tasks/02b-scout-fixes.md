# Task 02b: Scout fixes from review

Branch: `fix/scout-review-fixes`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

Close three gaps found when the Scout was reviewed.

## Build, in `src/scout/`, each with tests

1. **Protect the override file.** `protectedPaths` always includes `nightshift.yml`, whether or not the file exists. Otherwise a repair could edit the file to remove a failing check.
2. **No install step without a package.json.** When the repository has no `package.json`, `install` is an empty string. Add a short comment on `RepoProfile.install` in `src/types.ts` saying an empty string means there is nothing to install.
3. **Yarn 2 and later.** When the `packageManager` field declares yarn at version 2 or later, the install command is `yarn install --immutable`. Keep `yarn install --frozen-lockfile` for yarn 1 and when no version is declared.

## Limits

Change nothing else in the Scout.

## Done when

Lint, tests and build pass, and each of the three changes has a test that fails without it.
