# Task 04: night queue

Branch: `feat/night-queue`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

A list of pull requests to process in one night that survives the program being killed at any moment.

## Build, in `src/state/queue.ts`

1. The queue is stored as JSON in `state/queue.json`. The folder is a parameter with that default, so tests can use a temporary folder.
2. Each entry holds: the pull request number, its head commit, the main commit it was queued against, a status, the number of attempts, and timestamps for queued, started and finished.
3. Statuses: `pending`, `in_progress`, `done`, `failed`.
4. **Atomic writes.** Write to a temporary file in the same folder, flush it, then rename it over the real file. A kill during a write must never leave a damaged `queue.json`. A leftover temporary file from an earlier crash is ignored and replaced.
5. Functions:
   - `loadQueue` returns an empty queue when there is no file.
   - `enqueue(items)` adds pull requests. A pull request already `done` or `failed` for the same head commit and the same main commit is not added again. One whose head or main commit changed is queued again as `pending`.
   - `next()` returns the `in_progress` entry if there is one, so an interrupted pull request is picked up first. Otherwise it returns the `pending` entry with the lowest number, marks it `in_progress` and saves.
   - `markDone(pr)` and `markFailed(pr, reason)`.
   - `counts()` returns how many entries are in each status.
6. Every function that changes the queue saves it before returning.
7. A `queue.json` that is not valid JSON, or has the wrong shape, produces a clear error. It is never silently replaced with an empty queue.

## Tests, in `tests/state/`

- an empty start, enqueue, and the order `next()` returns;
- `next()` returning the `in_progress` entry again after a simulated restart (load the file in a fresh instance);
- the skip rule for the same commits, and re-queueing when a commit changed;
- a leftover temporary file not affecting the next load or save;
- a damaged `queue.json` producing an error;
- `counts()`.

## Limits

No GitHub calls here. The queue is given its items by a caller.

## Done when

Lint, tests and build pass, and every case above is covered.
