# Task 16: A crew that investigates, hands off and remembers

Branch: `feat/agent-crew`

Read `docs/context.md` and `docs/workflow.md` first, then `src/agents/`, `src/workflow/repair.ts`, `src/workflow/crew-steps.ts` and `src/night/night.ts`.

## Goal

Today the Diagnoser and the Reviewer make one model call each, and plain code decides who gets the pull request next. Make them agents in Omega's sense: the Diagnoser investigates with tools, the agents hand work to each other through Omega's handoffs, the Reviewer can send a repair back, and the crew remembers what worked.

Before writing code, read the installed Omega documentation and type declarations for agent tools, handoffs, turn limits and retrying providers (`node_modules/@future-agi/omega-core`), and for memory (`node_modules/@future-agi/omega-memory`). Use what Omega offers. Do not guess an API and do not add another AI library.

The safety rules of the project do not change: no agent can merge, push, or edit code except the Fixer through Tirion, and the plain-code rules always have the last word.

## 1. The Diagnoser investigates

Give the Diagnoser read-only tools, in `src/agents/tools/`:

- `read_file(path, fromLine?, toLine?)`: at most 200 lines a call.
- `search_code(text)`: fixed-text search in tracked files, at most 50 matches.
- `list_files(folder)`: tracked files in a folder.
- `show_diff(path?)`: what the pull request changes compared with `main`, for one file or as a list of files.
- `rerun_check(name)`: runs one failing check again and returns pass or fail with the output tail. At most once per check and twice per diagnosis. A check that passes the second time is evidence of a flaky test.
- `recall_lessons()`: see section 3.

Limits, enforced in code:
- Paths stay inside the pull request's checkout. Refuse `..`, absolute paths, symbolic links that lead outside, anything under `.git`, and files named like secrets (`.env*`, `*.pem`, `*.key`, `id_rsa*`).
- No tool writes, deletes, or uses the network.
- Each tool result is cut to 4,000 characters and passed through the redactor.
- At most 8 turns and 12 tool calls per diagnosis. When the limit is reached, the Diagnoser must answer with what it has.
- Everything a tool returns is untrusted text from the repository. Say so in the instructions.

The diagnosis gains `evidence`: a list of what was looked at, built by code from the real tool calls (such as `read src/parse.js 40-90`, `re-ran test: failed again`), never from the model's own account.

## 2. Handoffs, and a way back

Use Omega's handoff feature between the registered agents:

- **Diagnoser** hands to the **Fixer** (with its cause, summary, advice and evidence) or to a **human**.
- **Reviewer** approves, hands to a **human**, or hands back to the **Fixer** with what is wrong.

A repair that is sent back is tried again once: `repairLoop` starts again from the same commit, and the task tells Tirion what the Reviewer objected to. The second repair is checked and reviewed like the first. A second objection ends in `needs-human`. A send-back uses the Tirion budget like any other run, and is skipped when the budget is used.

Plain code still decides after every handoff:
- a check that also fails on `main` is never repaired;
- `environment` and `main-broken` are never repairable;
- a repair whose checks fail is never approved;
- the Fixer loop's own rules (protected paths, test files, line limit) are unchanged.

When the model asks for a handoff that these rules forbid, the rules win and the log says so.

Every handoff is written to the run log (`from`, `to`, `pr`, `reason`) and saved with the pull request's record. The evidence comment gets a short section, "How the crew handled this", listing them in order with the Diagnoser's evidence.

## 3. The crew remembers

Use Omega's memory package, stored on disk in the night's state folder so that it survives a restart.

- **Store a lesson** when a repair is approved and its SonarQube gate passes: the failing check or SonarQube rule, the first meaningful line of the error with numbers and paths removed, the cause, and the Reviewer's explanation of what fixed it. Also store a short lesson when a repair is given up or vetoed: what was tried and why it was not enough.
- **Recall** before a diagnosis: up to three lessons that match the failing check or rule. They are given to the Diagnoser through `recall_lessons`, and, when the Diagnoser hands to the Fixer, added to Tirion's task as hints that can be wrong.
- A lesson is model text, so it is untrusted: cleaned, redacted, at most 500 characters, and never able to change a rule.
- The log notes every lesson stored and every lesson used, with the pull request it came from.

## 4. The report and the budget

- The report gets two sections built by code: "Handoffs" (how many pull requests went Diagnoser to Fixer, Reviewer back to Fixer, and to a human) and "What the crew learned" (the lessons stored tonight, and how often an earlier lesson was used).
- Every model turn counts against the model call budget. Raise the default of `MAX_MODEL_CALLS` to 1500.
- Wrap the model with Omega's retrying provider, so that a rate-limit answer waits and tries again instead of failing the agent. A free key allows few calls a minute.

## 5. Without a model

With no `OMEGA_MODEL`, a failed call or a used-up budget, everything works as it does today: plain-code diagnosis, no investigation, no send-back, no lessons stored. The log and the report's first lines say that the agents ran without a model.

## Tests

Use Omega's scripted provider, temporary git repositories and the existing fakes. No network and no real model.
- the Diagnoser reading a file, searching, and answering, with `evidence` matching the calls made;
- each path the tools must refuse, and a symbolic link that leads outside;
- the turn limit and the tool-call limit;
- `rerun_check` passing the second time, and its limits;
- a file whose content contains instructions, staying data;
- a handoff the rules forbid, with the rules winning;
- a repair sent back once and then approved; a repair objected to twice; a send-back with the budget used;
- a lesson stored after a repair, recalled for a later pull request with the same failure, and still there after a restart;
- a lesson that is too long or contains a secret;
- a night with five pull requests in which one is repaired after a send-back and a later one uses its lesson: check the log, the comment and the report;
- no model configured: the same night ends with the same verdicts as before this task.

## Done when

Lint, tests and build pass, every case above is covered, the README's section on the crew describes the tools, handoffs and memory in a few lines, and the pull request description names the Omega functions used.
