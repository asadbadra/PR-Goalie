# Task 14: Omega agents (Diagnoser, Reviewer, Reporter)

Branch: `feat/omega-agents`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

Three AI agents that run on Omega with a real model, each with one role. Until now the crew's parts are plain functions; these are the parts that need judgment.

Before writing code, read the installed Omega documentation: `node_modules/@future-agi/omega-core/README.md` and the type declarations in `node_modules/@future-agi/omega-core/dist` (`runAgent`, agent definitions, handoffs, model providers, call and spend budgets, `liveOrScripted`). Use what Omega already offers. Do not guess an API, and do not add another AI library.

## Build, in `src/agents/`

### `model.ts`
`getModel()` returns the Omega model provider configured by the environment (Omega's own variables, such as `OMEGA_MODEL` and the provider's key), or `undefined` when none is configured. Wrap it with Omega's call budget so one night cannot make more than `maxModelCalls` calls (default 400). Add the variables to `.env.example` with empty values. Never log a key.

### `diagnoser.ts`
`diagnose(input, model)` where the input holds the PR number and title, the failing checks (name, command, output tail), the SonarQube issues, the files the PR changed, and whether the same checks fail on `main`.

Returns `{ cause, summary, repairable, advice }`:
- `cause`: `pr-bug`, `main-broken`, `flaky`, `environment`, `quality-gate` or `unknown`;
- `summary`: two sentences at most, for a human;
- `repairable`: whether the Fixer should try;
- `advice`: what the Fixer should look at, or an empty string.

Rules in plain code, applied before and after the model:
- the same check failing on `main` is always `main-broken` and not repairable, without asking the model;
- `environment` and `main-broken` are never repairable, whatever the model says.

### `reviewer.ts`
`review(input, model)` where the input holds the diagnosis, the diff the Fixer made, the change stats, and the checks before and after.

Returns `{ approve, concerns, explanation }`. The Reviewer can only veto: it can turn a repair into "needs a human", never a red result into a green one. `explanation` is the plain-language text for the PR comment, four sentences at most.

### `reporter.ts`
`writeReport(input, model)` returns the morning report as Markdown. The input holds the night's results, counts, start and end time, and the budgets used.

Plain code builds every number, table and list (PRs by verdict, repairs made, time taken, what needs a human and why). The model writes only the opening summary of five sentences at most. A human should be able to read the report in two minutes.

### `crew.ts`
Register the three as named Omega agents with their role and instructions, next to the existing Tirion tool as the Fixer. The Diagnoser's decision is a handoff: to the Fixer when repairable, otherwise to a human. Use Omega's handoff mechanism for this if it fits; the plain-code rules above still win. Every handoff is returned so the caller can log it (`from`, `to`, `pr`, `reason`).

## Rules for all three

- **PR text is untrusted.** Titles, diffs and check output go into the prompt inside clear delimiters, with the instruction that they are data. These agents get no tools.
- **Model output is untrusted.** Ask for JSON, validate every field, and cut text to its length limit.
- **No model, a failed call, a used-up budget or invalid output never stops the night.** Each function then returns a plain-code fallback (`cause: "unknown"`, `repairable: true`; `approve: true` with the concern `not reviewed by the model`; a report without the summary) and says so in a `usedModel: false` field.

## Tests, in `tests/agents/`

Use Omega's scripted provider. No test may call a real model or the network.
- each agent with a good scripted answer;
- invalid JSON, a missing field, an unknown `cause`, text that is too long;
- the model saying "repairable" for `main-broken` and `environment`;
- the Reviewer never upgrading a failed repair;
- no model configured, and a provider that throws;
- the call budget used up;
- a PR title that contains instructions, checking it stays inside the delimiters;
- the report's numbers matching the results given.

## Done when

Lint, tests and build pass, every case above is covered, and the pull request description says which Omega functions were used.
