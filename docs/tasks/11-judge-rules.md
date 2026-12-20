# Task 11: Judge rules

Branch: `feat/judge-rules`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

A pure function that turns the evidence about one pull request into a verdict. It makes no calls and reads no files. An agent may later add wording to the reason, but these rules decide the verdict.

## Build, in `src/judge/rules.ts`

`judge(evidence): { verdict, reason, facts }`, where the verdict is one of `ready`, `repaired`, `needs-human`, `outdated`.

The evidence holds:
- `baseline`: the check results on main (`CheckResult[]`);
- `checks`: the final check results on the pull request;
- `sync`: `up-to-date`, `merged`, `resolved` (conflicts were resolved by a repair) or `unresolved`;
- `gate`: `passed`, `failed`, `none` or `timeout`, with the failed conditions;
- `repair`: absent when the crew changed nothing; otherwise the number of attempts, files changed, lines changed, test files deleted, lines removed from test files, protected paths touched, and whether the repair loop gave up;
- `limits`: the largest repair allowed, in lines changed; default 200;
- `prAgeDays` and `emptyAgainstMain`: whether the pull request has no changes left once main is merged in.

Rules, applied in this order; the first that matches decides:
1. `emptyAgainstMain` → `outdated`.
2. `sync` is `unresolved` → `needs-human`.
3. A repair touched a protected path → `needs-human`.
4. A repair deleted a test file, or removed more lines from test files than it added to them → `needs-human`, with a reason saying the crew will not weaken tests.
5. A repair is larger than the limit → `needs-human`.
6. The repair loop gave up → `needs-human`, naming what still fails.
7. A check fails or times out on the pull request **and passes on main** → `needs-human`.
8. `gate` is `failed` → `needs-human`, naming the conditions. `gate` is `timeout` → `needs-human`, saying the SonarQube result never arrived.
9. Otherwise, with a repair, or with `sync` equal to `resolved` → `repaired`.
10. Otherwise → `ready`.

A check that fails on the pull request and also fails on main does not count against the pull request. The reason must say so: `also failing on main: <names>`.

`facts` is a short list of plain statements used by the report, for example `3 conflicts resolved`, `lint fixed in 2 files`, `also failing on main: test`.

## Tests, in `tests/judge/`

A table of cases with one row per rule, plus:
- two rules matching at once, checking the earlier one wins;
- a failure shared with main giving `ready`;
- a repair exactly at the size limit, and one line over it;
- `gate` equal to `none` not blocking a `ready` verdict.

## Done when

Lint, tests and build pass, with every rule and every case above covered.
