import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AgentWorkflowRunner,
  createOmega,
  defineWorkflow,
  echoModel,
  toolStep,
} from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTirionTool, runTirion, type TirionOptions } from "../../src/tools/tirion.js";

const fakeTirion = fileURLToPath(new URL("../fixtures/fake-tirion.mjs", import.meta.url));

let dir: string;
let checkout: string;
let options: TirionOptions;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "goalie-tirion-"));
  checkout = join(dir, "checkout");
  execFileSync("git", ["init", "-q", checkout]);
  // Omega encrypts its session file. A throwaway key keeps tests away from the one in ~/.omega.
  vi.stubEnv("OMEGA_STORE_KEY", randomBytes(32).toString("base64"));
  options = {
    command: [process.execPath, fakeTirion],
    resultDir: join(dir, "results"),
    sessionFile: join(dir, "sessions.json"),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("runTirion", () => {
  it("reports success when Tirion completes the task", async () => {
    const result = await runTirion("create file", checkout, options);

    expect(result).toMatchObject({
      status: "succeeded",
      summary: "Created hello.txt.",
      exitCode: 0,
    });
    expect(readFileSync(join(checkout, "hello.txt"), "utf8")).toBe("hi");
    expect(existsSync(result.resultFile)).toBe(true);
    expect(result.durationSec).toBeGreaterThan(0);
  });

  it.each([
    ["fail", "failed", 1, "Could not do it."],
    ["lose connection", "connection_lost", 75, "Connection lost."],
    ["time out", "timed_out", 143, "code 143"],
    ["exit 0 without a result", "failed", 0, "no readable result"],
    ["exit 0 with a broken result", "failed", 0, "no readable result"],
  ])("returns a result for: %s", async (task, status, exitCode, summary) => {
    const result = await runTirion(task, checkout, options);

    expect(result).toMatchObject({ status, exitCode });
    expect(result.summary).toContain(summary);
  });

  it("stops a Tirion that hangs past its timeout, and leaves no process running", async () => {
    const result = await runTirion("sleep", checkout, {
      ...options,
      timeoutSec: 1,
      shutdownGraceSec: 1,
    });

    expect(result.status).toBe("timed_out");
    expect(result.durationSec).toBeGreaterThanOrEqual(2);
    expect(result.durationSec).toBeLessThan(15);
    const pids = JSON.parse(readFileSync(join(checkout, "pids.json"), "utf8")) as number[];
    expect(pids).toHaveLength(2);
    await expect.poll(() => pids.filter(isRunning), { timeout: 5_000 }).toEqual([]);
  }, 30_000);

  it("returns a failure when the program or the checkout does not exist", async () => {
    const noProgram = await runTirion("create file", checkout, {
      ...options,
      command: ["no-such-program-for-goalie"],
    });
    const noCheckout = await runTirion("create file", join(dir, "missing"), options);

    expect(noProgram.status).toBe("failed");
    expect(noProgram.summary).not.toBe("");
    expect(noCheckout.status).toBe("failed");
  });

  it("runs Tirion unattended, with workspace access and its limits", async () => {
    const { summary } = await runTirion("show args", checkout, {
      ...options,
      timeoutSec: 30,
      maxModelRequests: 5,
    });

    expect(summary).toContain("--access workspace");
    expect(summary).toContain("--prompt-permission-mode allow-and-record");
    expect(summary).toContain("--timeout 30");
    expect(summary).toContain("--max-model-requests 5");
  });

  it("passes sign-in locations but no tokens", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
    vi.stubEnv("GITHUB_TOKEN", "not-a-real-token");
    vi.stubEnv("SONAR_TOKEN", "not-a-real-token");

    const names = (await runTirion("show env", checkout, options)).summary.split(",");

    expect(names).toContain("CLAUDE_CONFIG_DIR");
    expect(names).not.toContain("GITHUB_TOKEN");
    expect(names).not.toContain("SONAR_TOKEN");
  });

  it("stops git push from inside a Tirion run", async () => {
    const remote = join(dir, "remote.git");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8" });
    git("init", "-q", "--bare", remote);
    git("remote", "add", "origin", remote);
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x");

    const { summary } = await runTirion("push", checkout, options);

    expect(summary).toMatch(/^push exit [1-9]/);
    // Refused by our push address, not by some unrelated problem with the remote.
    expect(summary).toContain("disabled");
    expect(git("--git-dir", remote, "for-each-ref")).toBe("");
  });
});

describe("createTirionTool", () => {
  async function runStep(task: string) {
    const tool = createTirionTool(options);
    const app = createOmega({ providers: [echoModel()], tools: [tool] });
    const { workflow } = defineWorkflow({
      name: "tirion step",
      steps: [toolStep("repair", tool, { arguments: { task, checkout } })],
    });
    const run = await new AgentWorkflowRunner({ runtime: app.runtime }).run(workflow, { input: {} });
    return { run, step: run.steps.find((step) => step.nodeId === "repair") };
  }

  it("hands a task to Tirion from an Omega step", async () => {
    const { run, step } = await runStep("create file");

    expect(run.status).toBe("succeeded");
    expect(step?.toolResult?.content).toMatchObject({ status: "succeeded" });
    expect(existsSync(join(checkout, "hello.txt"))).toBe(true);
  });

  it("gives a failed task back as the step's output without failing the workflow", async () => {
    const { run, step } = await runStep("fail");

    expect(run.status).toBe("succeeded");
    expect(step?.toolResult?.content).toMatchObject({ status: "failed", summary: "Could not do it." });
  });
});
