# Task 06: per-PR workflow with saved progress

Branch: `feat/pr-workflow`
Base: `feat/night-queue`

Read `docs/context.md` and `docs/workflow.md` first. Use the queue as it exists on the base branch; where this brief's function names differ from that code, use the code's names.

## Goal

One pull request goes through fixed steps as an Omega workflow. If the program is killed at any point and started again, finished steps are not repeated and the interrupted step runs again from its start.

## Build, in `src/workflow/`

1. An Omega workflow with three steps in order: `sync`, `check`, `verdict`. Use the workflow API in `@future-agi/omega-core`; read the installed type definitions for the exact names. The documentation calls them `defineWorkflow`, `toolStep`, `outputStep` and `AgentWorkflowRunner`.
2. The step bodies are passed in as functions, so tests can use stubs. Provide default bodies:
   - `sync`: a stub that records the pull request as synced. The real one comes later.
   - `check`: a stub that returns an empty list of check results. The Checker is being built on another branch, so do not import it. The real step body is passed in by the caller in a later task.
   - `verdict`: builds a `PrResult` (see `src/types.ts`): `ready` when everything passed, otherwise `needs-human` with a reason naming the failed checks.
3. **Saving checkpoints.** Omega keeps workflow checkpoints in memory. After every checkpoint event, write the checkpoint to `state/checkpoints/pr-<number>.json`, to a temporary file first and then renamed.
4. `runPr(pr, deps)`:
   - If a checkpoint file exists for this pull request, resume from it. Otherwise start fresh.
   - On success, delete the checkpoint file and return the `PrResult`.
   - Every step has a timeout.
5. `runNight(deps)`: loop over the night queue from task 04. Take `next()`, call `runPr`, then `markDone` or `markFailed`, until the queue has nothing pending. A failure in one pull request never stops the loop.
6. Results are appended to `runs/<date>/results.json`, written atomically. A pull request already present in the file is replaced, not added twice.

## Tests, in `tests/workflow/`

- a full run with stub steps, checking the order and the final result;
- **the crash test:** start a run in a child process whose `check` step waits, kill the child with SIGKILL, start again in a new process, and check that `sync` did not run a second time and `check` ran again;
- a step that throws, checking the pull request is marked failed and the loop moves on;
- `runNight` over three queued pull requests with one failing;
- running the same pull request twice, checking `results.json` holds one entry for it.

## Limits

- No real git, GitHub, SonarQube or Tirion calls in this task.
- No model calls. The steps here are deterministic.

## Done when

Lint, tests and build pass, and the crash test passes five times in a row.
