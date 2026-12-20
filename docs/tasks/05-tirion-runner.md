# Task 05: handing work to Tirion

Branch: `feat/tirion-runner`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

One function the rest of the crew calls to give Tirion a task in a checked-out repository and get back a clear result. Every code change at night goes through this function.

## Build, in `src/tools/tirion.ts`

`runTirion(task, checkout, options?)` returns `{ status, summary, exitCode, resultFile, durationSec }`, where `status` is `completed`, `failed`, `timed_out` or `retryable`.

1. **Launch through Omega.** Use Omega's supervisor for external command-line agents from `@future-agi/omega-core`. Read the installed package's type definitions for the exact names; the documentation calls them `SubagentSupervisor`, `createShellSubagentProfile` and `FileSubagentSessionStore`. The supervisor writes the task text to the command's standard input.
2. **The command:**
   ```
   tirion --prompt - --cd <checkout> --access workspace
          --format result-json --result-file <resultFile>
          --timeout <seconds> --max-model-requests <n>
          --prompt-permission-mode fail-on-ask
   ```
   `--prompt -` makes Tirion read the task from standard input. The command name, timeout and request limit are options with defaults of `tirion`, 900 seconds and 40.
3. **Environment.** Omega passes only a small environment to the command. Tirion needs its own folder (`~/.tirion`) and Claude Code's folder (`~/.claude`) to find its sign-in, so make both available and writable in whatever sandbox setting the supervisor uses.
4. **Result.** Read the result file for the outcome status and the final text. Map exit codes: 0 is `completed`; 75 is `retryable` (the provider connection was lost); 143 or a supervisor timeout is `timed_out`; anything else is `failed`. A missing or unreadable result file with exit code 0 is `failed`.
5. **No exceptions for failures.** A failed, timed-out or retryable run is a returned status. Throw only when the command cannot be started at all.
6. Result files go under `runs/<date>/tirion/`, one per call, named with a timestamp and a short label from `options.label`.

**If the supervisor cannot be used** for a reason you can show from the type definitions or a failing trial, build the same function on a Node child process with the task written to its standard input, and say so in your report with the reason. Keep the function's shape the same.

## Tests, in `tests/tools/`

Tests must not call the real Tirion. Point the command option at small fake scripts created in a temporary folder that:
- write a valid result file and exit 0;
- exit 1;
- exit 75;
- sleep past a 1-second timeout;
- exit 0 without writing a result file;
- echo their standard input into the result file, to prove the task text arrives.

Also test a command that does not exist.

## Limits

- This function never runs `git push` and never gives Tirion permission to.
- No retry loop here. The caller decides whether to retry.

## Done when

Lint, tests and build pass, the tests cover every case above, and your report says whether the Omega supervisor or the fallback is in use.
