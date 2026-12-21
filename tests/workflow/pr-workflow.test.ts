import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NightQueue, type PrRef } from "../../src/state/queue.js";
import type { RanCheck } from "../../src/types.js";
import {
  interruptedStep,
  type PrWorkflowDeps,
  runPr,
  todaysRunDir,
} from "../../src/workflow/pr-workflow.js";
import { loadResults, saveResult } from "../../src/workflow/results.js";
import type { PrSteps } from "../../src/workflow/steps.js";
import { workQueue } from "../../src/workflow/work-queue.js";

const nightProcess = fileURLToPath(new URL("../fixtures/night-process.mjs", import.meta.url));

let dir: string;
let calls: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "goalie-workflow-"));
  calls = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const ref = (pr: number, headSha = `head-${pr}`): PrRef => ({ pr, headSha, mainSha: "main-1" });

const result = (name: string, status: RanCheck["status"] = "pass"): RanCheck => ({
  name,
  command: `run ${name}`,
  status,
  durationSec: 1,
  outputTail: `${name} output`,
});

const nothing = () => Promise.resolve(null);

/** Stub steps. Sync and check note each call, and the verdict depends on the checks alone. */
function deps(steps: Partial<PrSteps> = {}): PrWorkflowDeps {
  return {
    stateDir: join(dir, "state"),
    runDir: join(dir, "run"),
    steps: {
      sync: ({ pr }) => {
        calls.push(`sync ${pr.pr}`);
        const branch = `nightshift/pr-${pr.pr}`;
        return Promise.resolve({ status: "merged", branch, sha: "s", emptyAgainstMain: false });
      },
      check: ({ pr }) => {
        calls.push(`check ${pr.pr}`);
        return Promise.resolve([result("lint"), result("test")]);
      },
      publish: nothing,
      sonar: nothing,
      repair: nothing,
      republish: nothing,
      resonar: nothing,
      verdict: ({ pr, check, startedAt }) =>
        Promise.resolve({
          pr: pr.pr,
          verdict: check.every(({ status }) => status === "pass") ? "ready" : "needs-human",
          reason: "stub",
          checks: check,
          startedAt,
          finishedAt: new Date().toISOString(),
        }),
      ...steps,
    },
  };
}

const checkpointFile = (pr: number) => join(dir, "state", "checkpoints", `pr-${pr}.json`);
const savedResults = () => loadResults(join(dir, "run", "results.json"));

async function queueOf(...refs: PrRef[]): Promise<NightQueue> {
  const queue = await NightQueue.load(join(dir, "state", "queue.json"));
  await queue.add(refs);
  return queue;
}

describe("runPr", () => {
  it("runs the steps in order and saves the result", async () => {
    const outcome = await runPr(ref(7), deps());

    expect(calls).toEqual(["sync 7", "check 7"]);
    expect(outcome).toMatchObject({
      pr: 7,
      verdict: "ready",
      checks: [result("lint"), result("test")],
    });
    expect(Date.parse(outcome.finishedAt)).toBeGreaterThanOrEqual(Date.parse(outcome.startedAt));
    expect(await savedResults()).toEqual([outcome]);
    expect(existsSync(checkpointFile(7))).toBe(false);
  });

  it("hands everything the earlier steps returned to the verdict, long output included", async () => {
    const checks = Array.from({ length: 6 }, (_, index) => ({
      ...result(`check-${index}`),
      outputTail: `${index}`.repeat(8_000),
    }));
    const sonar = { gate: { status: "none" as const, failedConditions: [] }, issues: [] };
    let seen: unknown;
    const { steps } = deps();
    await runPr(
      ref(7),
      deps({
        check: () => Promise.resolve(checks),
        publish: () => Promise.resolve({ sha: "s", repairPr: 31 }),
        sonar: ({ publish }) => {
          expect(publish).toEqual({ sha: "s", repairPr: 31 });
          return Promise.resolve(sonar);
        },
        verdict: (record) => {
          seen = record;
          return steps.verdict(record);
        },
      }),
    );
    expect(seen).toMatchObject({
      pr: ref(7),
      sync: { status: "merged" },
      check: checks,
      publish: { repairPr: 31 },
      sonar,
      repair: null,
    });
  });

  it("does not save the result of a step that was running when the program had to stop", async () => {
    const stop = new AbortController();
    const check = () => {
      stop.abort();
      return Promise.resolve([result("test", "fail")]);
    };
    await expect(runPr(ref(7), { ...deps({ check }), stop: stop.signal })).rejects.toThrow("stopping");

    expect(await interruptedStep(ref(7), join(dir, "state"))).toBe("check");
    expect(await interruptedStep(ref(7, "head-new"), join(dir, "state"))).toBeUndefined();
    expect(await runPr(ref(7), deps())).toMatchObject({ verdict: "ready" });
    expect(calls).toEqual(["sync 7", "check 7"]);
  });

  it("keeps one result for a PR that is run twice", async () => {
    await runPr(ref(7), deps());
    await runPr(ref(8), deps());
    const again = await runPr(ref(7), deps({ check: () => Promise.resolve([result("test", "fail")]) }));

    const results = await savedResults();
    expect(results.map(({ pr }) => pr)).toEqual([7, 8]);
    expect(results[0]).toEqual(again);
  });

  it("stops a step that runs out of time, and tells it so", async () => {
    let stopped = false;
    const check: PrSteps["check"] = (_pr, signal) =>
      new Promise(() => {
        signal?.addEventListener("abort", () => {
          stopped = true;
        });
      });

    await expect(
      runPr(ref(7), { ...deps({ check }), timeoutsMs: { check: 50 } }),
    ).rejects.toThrow("timed out");
    expect(stopped).toBe(true);
  });

  describe("with a checkpoint left behind", () => {
    beforeEach(async () => {
      const check = () => Promise.reject(new Error("check blew up"));
      await expect(runPr(ref(7), deps({ check }))).rejects.toThrow("check blew up");
      expect(calls).toEqual(["sync 7"]);
      calls = [];
    });

    it("carries on after the last finished step", async () => {
      await runPr(ref(7), deps());

      expect(calls).toEqual(["check 7"]);
    });

    it("starts over when the PR has new commits", async () => {
      await runPr(ref(7, "head-new"), deps());

      expect(calls).toEqual(["sync 7", "check 7"]);
    });

    it("starts over when the checkpoint is damaged", async () => {
      writeFileSync(checkpointFile(7), "{");

      await runPr(ref(7), deps());

      expect(calls).toEqual(["sync 7", "check 7"]);
    });
  });
});

describe("workQueue", () => {
  it("marks a PR whose step throws as failed, and finishes the others", async () => {
    const queue = await queueOf(ref(1), ref(2), ref(3));
    const check: PrSteps["check"] = ({ pr }) =>
      pr.pr === 2 ? Promise.reject(new Error("check blew up")) : Promise.resolve([result("test")]);
    const settled: string[] = [];

    await workQueue({
      ...deps({ check }),
      queue,
      onSettled: async ({ pr }, error) => void settled.push(`${pr} ${error ? "failed" : "done"}`),
    });
    expect(settled).toEqual(["1 done", "2 failed", "3 done"]);

    expect(queue.entries.map(({ status }) => status)).toEqual(["done", "failed", "done"]);
    expect(queue.entries[1]?.error).toContain("check blew up");
    expect((await savedResults()).map(({ pr }) => pr)).toEqual([1, 3]);
  });

  it("leaves the rest waiting when no more may start", async () => {
    const queue = await queueOf(ref(1), ref(2));
    await workQueue({ ...deps(), queue, mayStart: () => calls.length === 0 });
    expect(queue.entries.map(({ status }) => status)).toEqual(["done", "pending"]);
  });

  it("leaves a PR in progress when the program has to stop", async () => {
    const queue = await queueOf(ref(1), ref(2));
    const stop = new AbortController();
    const check = () => {
      stop.abort();
      return Promise.reject(new Error("killed"));
    };
    await workQueue({ ...deps({ check }), queue, stop: stop.signal });
    expect(queue.entries.map(({ status }) => status)).toEqual(["in_progress", "pending"]);
  });
});

describe("a killed program", () => {
  const start = (mode: "hang" | "finish") =>
    spawn(process.execPath, [nightProcess, dir, mode], { stdio: ["ignore", "ignore", "inherit"] });
  const steps = () => {
    const log = join(dir, "steps.log");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };

  it("resumes at the interrupted step without repeating the finished one", async () => {
    await queueOf(ref(7));

    const first = start("hang");
    const killed = once(first, "exit");
    try {
      await expect.poll(steps, { timeout: 20_000 }).toEqual(["sync", "check"]);
    } finally {
      first.kill("SIGKILL");
    }
    await killed;
    expect(existsSync(checkpointFile(7))).toBe(true);

    const [exitCode] = (await once(start("finish"), "exit")) as [number | null];

    expect(exitCode).toBe(0);
    expect(steps()).toEqual(["sync", "check", "check"]);
    expect((await queueOf()).entries[0]).toMatchObject({ status: "done", attempts: 2 });
    expect(await savedResults()).toMatchObject([{ pr: 7, verdict: "ready" }]);
    expect(existsSync(checkpointFile(7))).toBe(false);
  }, 60_000);
});

describe("results", () => {
  it("refuses to overwrite a file it cannot read", async () => {
    const outcome = await runPr(ref(7), deps());
    const file = join(dir, "run", "results.json");
    writeFileSync(file, "{");

    await expect(saveResult(file, outcome)).rejects.toThrow("not a valid results file");
    expect(readFileSync(file, "utf8")).toBe("{");
  });

  it("names the night's folder by date", () => {
    expect(todaysRunDir(new Date(2026, 0, 5))).toBe(join("runs", "2026-01-05"));
  });
});
