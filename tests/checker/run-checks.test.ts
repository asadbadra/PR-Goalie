import { describe, expect, it } from "vitest";
import { allPassed, runChecks } from "../../src/checker/run-checks.js";
import type { CheckResult, RepoProfile } from "../../src/types.js";
import { makeRepo } from "../scout/fixture.js";

function profile(install: string, commands: Record<string, string>): RepoProfile {
  const checks = Object.entries(commands).map(([name, command]) => ({
    name,
    command,
    timeoutSec: 5,
  }));
  return { install, checks, protectedPaths: [], source: "detected" };
}

const summary = ({ name, status }: CheckResult) => `${name} ${status}`;

describe("runChecks", () => {
  it("runs every check in order after a failure, reporting each as it finishes", async () => {
    const seen: string[] = [];
    const { install, checks } = await runChecks(
      await makeRepo(),
      profile("echo ok > installed", { lint: "cat installed", test: "exit 1", build: "echo b" }),
      { onResult: (result) => void seen.push(summary(result)) },
    );
    expect(install).toMatchObject({ name: "install", status: "pass" });
    expect(checks.map(summary)).toEqual(["lint pass", "test fail", "build pass"]);
    expect(checks[0]?.outputTail).toBe("ok");
    expect(install.command).toBe("echo ok > installed");
    expect(checks.map(({ command }) => command)).toEqual(["cat installed", "exit 1", "echo b"]);
    expect(seen).toEqual(["install pass", "lint pass", "test fail", "build pass"]);
  });

  it.each([
    ["fails", "echo broken; exit 1", "fail"],
    ["times out", "echo broken; sleep 30", "timeout"],
  ])("runs no checks when the install %s", async (_name, install, status) => {
    const results = await runChecks(await makeRepo(), profile(install, { test: "echo t" }), {
      installTimeoutSec: 1,
    });
    expect(results.install).toMatchObject({ status, outputTail: "broken" });
    expect(results.checks).toEqual([]);
  });

  it("skips an empty install and still runs the checks", async () => {
    const results = await runChecks(await makeRepo(), profile("", { test: "echo t" }));
    expect(results.install).toMatchObject({ name: "install", status: "pass", durationSec: 0 });
    expect(results.install.outputTail).toContain("skipped");
    expect(results.checks.map(summary)).toEqual(["test pass"]);
  });
});

describe("allPassed", () => {
  const result = (status: CheckResult["status"]): CheckResult => ({
    name: "a",
    status,
    durationSec: 1,
    outputTail: "",
  });

  it.each([
    ["pass", ["pass", "pass"], true],
    ["pass", [], true],
    ["pass", ["pass", "fail"], false],
    ["pass", ["timeout"], false],
    ["fail", [], false],
  ] as const)("install %s with checks %j gives %s", (install, checks, expected) => {
    expect(allPassed({ install: result(install), checks: checks.map(result) })).toBe(expected);
  });
});
