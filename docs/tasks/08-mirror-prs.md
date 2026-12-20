# Task 08: mirroring pull requests into a target repository

Branch: `feat/mirror-prs`

Read `docs/context.md` and `docs/workflow.md` first.

## Goal

The crew needs a repository with a real backlog to work on. This tool recreates the open pull requests of an open-source project (the source) inside our own copy of it (the target), without the source project or its contributors ever being notified.

## Build

`src/tools/mirror.ts`, plus a command `npm run mirror -- --source <owner/repo> --target <owner/repo> --workdir <path> [--limit <n>] [--execute]`.

1. **Dry run by default.** Without `--execute`, nothing is pushed and no pull request is created. The tool prints what it would do.
2. **List** the source's open pull requests with the `gh` command line tool: number, title, body, author login, head commit. The function that runs `gh` and `git` is passed in, so tests can replace it.
3. **For each pull request:**
   - fetch its code into the work folder with `git fetch <source-url> pull/<n>/head`;
   - find the merge base between that commit and the source's default branch;
   - create one commit whose content is the pull request's head and whose only parent is the merge base (`git commit-tree`), so the real conflicts with today's main are kept;
   - point the branch `pr/<n>` at that commit and push it to the target;
   - open a pull request in the target from `pr/<n>` into the default branch, titled `[mirror #<n>] <cleaned title>`.
4. **Cleaning.** `cleanText(text)` is applied to the title, the body and the commit message. It must:
   - remove `@name` mentions, keeping the name without the `@`;
   - break issue and pull request references so they do not link: `#123` becomes `no. 123`, and `owner/repo#123` loses the `#` the same way;
   - replace every `github.com` link with its text, with the scheme and host removed;
   - remove closing keywords before references (`fixes`, `closes`, `resolves` and their variants).
   The body ends with a plain line crediting the original author by name, without an `@`, and saying the pull request is mirrored.
5. **Safe to run twice.** A pull request whose `pr/<n>` branch already exists in the target is skipped. A record of what was mirrored is kept in `state/mirror/<target>.json`, written atomically.
6. **Never writes to the source.** The only operations on the source are listing and fetching. Add a guard that refuses to run when source and target are the same repository.
7. A pull request that cannot be mirrored (no merge base, fetch fails) is reported and skipped. It does not stop the run.

## Tests, in `tests/tools/`

- `cleanText` on mentions, short and full references, closing keywords, markdown links and bare links to github.com, and text that needs no change;
- the git steps against two local bare repositories standing in for source and target: the mirrored commit has exactly one parent, that parent is the merge base, and its content equals the pull request's head;
- a dry run pushing nothing;
- a second run skipping what the first one mirrored;
- the same-repository guard;
- one unmirrorable pull request not stopping the others.

Tests must not reach the network. `gh` is always replaced in tests.

## Done when

Lint, tests and build pass, and every case above is covered.
