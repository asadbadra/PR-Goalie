import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NightQueue, type PrRef } from "../../src/state/queue.js";
import type { CheckResult } from "../../src/types.js";
import { runNight } from "../../src/workflow/night.js";
import { type PrWorkflowDeps, runPr, todaysRunDir } from "../../src/workflow/pr-workflow.js";
import { loadResults, saveResult } from "../../src/workflow/results.js";
import type { PrSteps } from "../../src/workflow/steps.js";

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

const result = (name: string, status: CheckResult["status"] = "pass"): CheckResult => ({
  name,
  status,
  durationSec: 1,
  outputTail: `${name} output`,
});

/** Stub steps that note each call, with the real verdict. */
function deps(steps: Partial<PrSteps> = {}): PrWorkflowDeps {
  return {
    stateDir: join(dir, "state"),
    runDir: join(dir, "run"),
    steps: {
      sync: ({ pr }) => {
        calls.push(`sync ${pr}`);
        return Promise.resolve({ status: "synced" });
      },
      check: ({ pr }) => {
        calls.push(`check ${pr}`);
        return Promise.resolve([result("lint"), result("test")]);
      },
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

  it("names the failed checks when a human is needed", async () => {
    const check = () =>
      Promise.resolve([result("lint"), result("test", "fail"), result("build", "timeout")]);

    expect(await runPr(ref(7), deps({ check }))).toMatchObject({
      verdict: "needs-human",
      reason: "Failed checks: test (fail), build (timeout).",
    });
  });

  it("does not call a PR ready when no checks ran, as with the default steps", async () => {
    const outcome = await runPr(ref(7), { ...deps(), steps: undefined });

    expect(outcome).toMatchObject({ verdict: "needs-human", reason: "No checks were run." });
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

describe("runNight", () => {
  it("marks a PR whose step throws as failed, and finishes the others", async () => {
    const queue = await queueOf(ref(1), ref(2), ref(3));
    const check: PrSteps["check"] = ({ pr }) =>
      pr === 2 ? Promise.reject(new Error("check blew up")) : Promise.resolve([result("test")]);

    await runNight({ ...deps({ check }), queue });

    expect(queue.entries.map(({ status }) => status)).toEqual(["done", "failed", "done"]);
    expect(queue.entries[1]?.error).toContain("check blew up");
    expect((await savedResults()).map(({ pr }) => pr)).toEqual([1, 3]);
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
