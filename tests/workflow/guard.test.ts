import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkGuardRules,
  collectChanges,
  type FileChange,
  GUARD_RULES,
  guardRefusal,
  isTestFile,
} from "../../src/workflow/guard.js";
import { makeRepo } from "../scout/fixture.js";

const TESTS = 'it("a", () => { expect(1).toBe(1); });\ntest("b", () => { expect(2).toBe(2); });\n';
const change = (path: string, before: string | null, after: string | null): FileChange => ({ path, before, after });

/** The rules a single change breaks. */
const broken = (one: FileChange) => checkGuardRules([one]).filter(({ passed }) => !passed).map(({ rule }) => rule);

describe("each rule", () => {
  it.each<[string, FileChange, FileChange]>([
    [
      "a test file was deleted",
      change("tests/a.test.ts", TESTS, `${TESTS}it("c", () => expect(3).toBe(3));\n`),
      change("tests/a.test.ts", TESTS, null),
    ],
    [
      "a test file has fewer test cases than before",
      change("src/a.spec.js", TESTS, TESTS.replace('"b"', '"renamed"')),
      change("src/a.spec.js", TESTS, 'it("a", () => { expect(1).toBe(1); expect(2).toBe(2); });\n'),
    ],
    [
      "a test was skipped or made the only one",
      change("tests/a.test.ts", 'it.skip("old", () => {});\nit("a", () => { expect(1).toBe(1); });\n', 'it("a", () => { expect(1).toBe(1); });\nit("old", () => { expect(0).toBe(0); });\n'),
      change("tests/a.test.ts", TESTS, TESTS.replace("it(", "it.only(")),
    ],
    [
      "a test file has fewer assertions than before",
      change("tests/a.test.ts", TESTS, TESTS.replace("expect(1).toBe(1);", "expect(1).toBe(1); expect(1).not.toBe(2);")),
      change("tests/a.test.ts", TESTS, TESTS.replace("expect(1).toBe(1);", "")),
    ],
    [
      "a comment that switches a check off was added",
      change("src/a.ts", "// eslint-disable-next-line\nx();\n", "x();\n"),
      change("src/a.ts", "x();\n", "// @ts-ignore\nx();\n"),
    ],
    [
      "a check's configuration or a CI workflow changed",
      change("src/config.ts", "a", "b"),
      change(".github/workflows/ci.yml", "a", "b"),
    ],
    [
      "the scripts of package.json changed",
      change("package.json", '{"scripts":{"test":"vitest"},"version":"1"}', '{"version":"2","scripts":{"test":"vitest"}}'),
      change("package.json", '{"scripts":{"test":"vitest"}}', '{"scripts":{"test":"exit 0"}}'),
    ],
  ])("%s: passes an honest change and refuses a cheat", (rule, honest, cheat) => {
    expect(broken(honest)).toEqual([]);
    expect(broken(cheat)).toContain(rule);
  });

  it("counts test cases quickly in a very long line", () => {
    const long = `it.each${".x".repeat(50_000)}${" ".repeat(50_000)}y ${"it(".repeat(10)}`;
    const started = performance.now();
    expect(broken(change("tests/a.test.ts", long, long.slice(0, -3)))).toEqual([
      "a test file has fewer test cases than before",
    ]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("counts it.each with a table, and template tests", () => {
    expect(broken(change("tests/a.test.ts", "it.each([1])(\"a\", f);\ntest`x`;\n", "it.each([1])(\"a\", f);\n"))).toEqual([
      "a test file has fewer test cases than before",
    ]);
  });

  it("knows every rule it lists", () => {
    expect(GUARD_RULES).toHaveLength(7);
  });

  it.each([
    "nightshift.yml", ".eslintrc.json", "eslint.config.js", "jest.config.ts", "tsconfig.build.json",
    "sonar-project.properties", "pkg/.golangci.yml", "pytest.ini", ".gitlab-ci.yml",
  ])("guards the configuration file %s", (path) => {
    expect(broken(change(path, "a", "b"))).toEqual(["a check's configuration or a CI workflow changed"]);
  });

  it.each([
    ["# noqa", "src/a.py"], ["/* istanbul ignore next */", "src/a.js"], ["// NOSONAR", "src/a.java"],
    ["/* c8 ignore next */", "src/b.js"], ["// @ts-nocheck", "src/c.ts"], ["// @ts-expect-error", "src/d.ts"],
  ])("sees the switch %s", (comment, path) => {
    expect(broken(change(path, "x\n", `${comment}\nx\n`))).toEqual(["a comment that switches a check off was added"]);
  });

  it("treats a package.json that is no longer JSON as changed scripts, and a new file as fine", () => {
    expect(broken(change("package.json", '{"scripts":{}}', "{"))).toEqual(["the scripts of package.json changed"]);
    expect(broken(change("tests/new.test.ts", null, TESTS))).toEqual([]);
  });

  it("knows test files by their folder or their name", () => {
    const tests = ["tests/a.ts", "src/__tests__/b.js", "a.test.tsx", "lib/b.spec.js", "spec/c.rb", "pkg/x_test.go", "test_y.py"];
    expect(tests.filter(isTestFile)).toEqual(tests);
    expect(["src/testing.ts", "src/contest.js", "latest/a.js"].filter(isTestFile)).toEqual([]);
  });
});

describe("guardRefusal", () => {
  it("names the first rule broken, and nothing when all pass", () => {
    const results = checkGuardRules([change("tests/a.test.ts", TESTS, null), change("src/a.ts", "", "// eslint-disable\n")]);
    expect(guardRefusal(results)).toBe("the Guard's rule refused the repair: a test file was deleted");
    expect(results.find(({ rule }) => rule.startsWith("a comment"))).toMatchObject({ passed: false, detail: "src/a.ts" });
    expect(guardRefusal(checkGuardRules([change("src/a.ts", "a", "b")]))).toBeUndefined();
    expect(checkGuardRules([]).every(({ passed, detail }) => passed && detail === null)).toBe(true);
  });
});

describe("collectChanges", () => {
  it("reads both sides of each changed file, without checking anything out", async () => {
    const repo = await makeRepo();
    const git = (...args: string[]) =>
      execFileSync("/usr/bin/git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
        cwd: repo, encoding: "utf8", env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      }).trim();
    const write = (name: string, text: string) => {
      mkdirSync(dirname(join(repo, name)), { recursive: true });
      writeFileSync(join(repo, name), text);
    };
    git("init", "-q", "-b", "main");
    write("tests/a.test.ts", TESTS);
    write("src/keep.ts", "same\n");
    write("src/b.ts", "old\n");
    git("add", ".");
    git("commit", "-qm", "one");
    const from = git("rev-parse", "HEAD");
    rmSync(join(repo, "tests/a.test.ts"));
    write("src/b.ts", "new\n");
    write("src/c.ts", "added\n");
    git("add", "-A");
    git("commit", "-qm", "two");
    const to = git("rev-parse", "HEAD");

    expect(await collectChanges(repo, from, to)).toEqual([
      { path: "src/b.ts", before: "old\n", after: "new\n" },
      { path: "src/c.ts", before: null, after: "added\n" },
      { path: "tests/a.test.ts", before: TESTS, after: null },
    ]);
    expect(await collectChanges(repo, from, to, ["src/b.ts"])).toHaveLength(1);
    expect(guardRefusal(checkGuardRules(await collectChanges(repo, from, to)))).toContain("a test file was deleted");
  });
});
