import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createRedactor } from "../../src/tools/redact.js";
import type { RanCheck, RepoProfile } from "../../src/types.js";
import { rerunFailures, type RerunOptions } from "../../src/workflow/flaky.js";
import { makeRepo } from "../scout/fixture.js";

const failed = (name: string, command: string): RanCheck => ({
  name, command, status: "fail", exitCode: 1, durationSec: 1, outputTail: "broken",
});

async function setup(changes: Partial<RerunOptions> = {}) {
  const dir = await makeRepo();
  const count = join(dir, "count");
  // The night's first run is given as failed; this command then fails once more and passes after that.
  const flaky = `n=$(cat ${count} 2>/dev/null || echo 0); echo $((n+1)) > ${count}; echo run $n hunter2-hunter2; [ "$n" -ge 1 ]`;
  const profile: RepoProfile = {
    install: "",
    checks: [
      { name: "test", command: flaky, timeoutSec: 5 },
      { name: "lint", command: "exit 1", timeoutSec: 5 },
    ],
    protectedPaths: [],
    source: "detected",
  };
  const reset = vi.fn(async () => undefined);
  const log = { event: vi.fn() };
  const options: RerunOptions = {
    pr: 7, checkout: dir, profile, reruns: 2, deadline: Number.POSITIVE_INFINITY, now: Date.now,
    redact: createRedactor({ MY_TOKEN: "hunter2-hunter2" }), log, reset, ...changes,
  };
  const checks = [
    { ...failed("install", ""), status: "pass" as const },
    failed("test", flaky),
    failed("lint", "exit 1"),
    failed("docs", "exit 1"),
  ];
  return { checks, options, reset, log };
}

describe("rerunFailures", () => {
  it("keeps a check that passes when run again as a pass, saying how often it failed", async () => {
    const { checks, options, reset, log } = await setup();
    const results = await rerunFailures(checks, options);
    expect(results[1]).toMatchObject({ name: "test", status: "pass", exitCode: 0, flaky: { failed: 2, runs: 3 } });
    expect(results[1]?.outputTail).toBe("run 1 ***");
    // A check that fails every time stays as it was; one the profile does not know is not run.
    expect(results[2]).toEqual(checks[2]);
    expect(results[3]).toEqual(checks[3]);
    expect(results[0]).toEqual(checks[0]);
    expect(reset).toHaveBeenCalledTimes(4);
    expect(log.event).toHaveBeenCalledExactlyOnceWith({ pr: 7, step: "flaky", check: "test", result: "failed 2 of 3 runs" });
  });

  it("stops at the number of reruns", async () => {
    const { checks, options } = await setup({ reruns: 1 });
    expect((await rerunFailures(checks, options))[1]).toMatchObject({ status: "fail", outputTail: "broken" });
  });

  it("runs nothing again with 0 reruns, or when the night would end first", async () => {
    for (const changes of [{ reruns: 0 }, { deadline: Date.now() + 1000 }]) {
      const { checks, options, reset } = await setup(changes);
      expect(await rerunFailures(checks, options)).toEqual(checks);
      expect(reset).not.toHaveBeenCalled();
    }
  });
});
