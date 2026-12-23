# Receipt for pull request 2

- Verdict: ready: nothing blocks it, and the crew changed no code
- From 2026-12-22T15:23:09.403Z to 2026-12-22T15:23:25.484Z
- Commits: head 00bc9f85521d, synced 4cdee0157bdd, repaired none
- SonarQube: passed on 4cdee0157bdd
- Lessons used: 0

## Checks

### install: pass (exit 0, 0 s)

`npm install --ignore-scripts --no-audit --no-fund`

```

up to date in 300ms
```

### lint: pass (exit 0, 1 s)

`npm run lint`

```

> papaparse@5.7.2 lint
> eslint --no-ignore papaparse.js Gruntfile.js .eslintrc.js 'tests/**/*.js'

```

### test: pass (exit 0, 8 s)

`npm run test-node`

```
    [32m✔[39m Complete is called after aborting
    [32m✔[39m Step functions can pause parsing
    [32m✔[39m Step functions can resume parsing (503ms)
    - Step functions can abort workers
    - beforeFirstChunk manipulates only first chunk
    - First chunk not modified if beforeFirstChunk returns nothing
    [32m✔[39m Should correctly guess custom delimiter when passed delimiters to guess.
    [32m✔[39m Should still correctly guess default delimiters when delimiters to guess are not given.
    [32m✔[39m Data is correctly parsed with chunks and duplicated headers
    - downloadTimeout aborts a slow remote request with a timeout error
    - downloadTimeout does not interfere with a request that finishes in time
    [32m✔[39m transformHeader is called exactly once per header when streaming in chunks

  Browser Tests
    - When parsing synchronously inside a web-worker not owned by PapaParse we should not invoke postMessage


  271 passing (7s)
  25 pending

```
