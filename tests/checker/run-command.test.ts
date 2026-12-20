import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "../../src/checker/run-command.js";
import { makeRepo } from "../scout/fixture.js";

afterEach(() => vi.unstubAllEnvs());

const run = async (command: string, timeoutSec = 10) =>
  runCommand(command, await makeRepo(), timeoutSec);

/** Waits for the process to be gone; a killed one can linger until the system clears it. */
async function expectStopped(pid: string | undefined) {
  expect(pid).toMatch(/^\d+$/);
  await vi.waitFor(() => expect(() => process.kill(Number(pid), 0)).toThrow("ESRCH"), 3000);
}

describe("runCommand", () => {
  it("passes a command that exits 0", async () => {
    const outcome = await run("echo done");
    expect(outcome).toMatchObject({ status: "pass", exitCode: 0, outputTail: "done" });
    expect(outcome.durationSec).toBeGreaterThan(0);
    expect(outcome.durationSec).toBeLessThan(5);
  });

  it("fails a command that exits with another code", async () => {
    expect(await run("exit 1")).toMatchObject({ status: "fail", exitCode: 1, outputTail: "" });
    expect(await run("no-such-program")).toMatchObject({ status: "fail", exitCode: 127 });
  });

  it("keeps standard output and standard error in order", async () => {
    const { outputTail } = await run("echo 1; echo 2 >&2; echo 3; echo 4 >&2");
    expect(outputTail).toBe("1\n2\n3\n4");
  });

  it("stops the command and its children at the timeout", async () => {
    const outcome = await run("sleep 30 & echo $!; sleep 30", 1);
    expect(outcome).toMatchObject({ status: "timeout", exitCode: null });
    expect(outcome.durationSec).toBeGreaterThanOrEqual(1);
    expect(outcome.durationSec).toBeLessThan(5);
    await expectStopped(outcome.outputTail);
  });

  it("also stops a child that moved to its own process group", async () => {
    const script =
      'const c = require("child_process").spawn("sleep", ["30"], { detached: true, stdio: "inherit" });' +
      "console.log(c.pid)";
    const outcome = await run(`"${process.execPath}" -e '${script}'; sleep 30`, 2);
    expect(outcome.status).toBe("timeout");
    await expectStopped(outcome.outputTail);
  });

  it("does not wait for a background process, and stops it", async () => {
    const outcome = await run("sleep 30 & echo $!");
    expect(outcome.status).toBe("pass");
    expect(outcome.durationSec).toBeLessThan(5);
    await expectStopped(outcome.outputTail);
  });

  it("keeps only the last 80 lines", async () => {
    const { outputTail } = await run("i=1; while [ $i -le 500 ]; do echo line $i; i=$((i+1)); done");
    const lines = outputTail.split("\n");
    expect(lines).toHaveLength(80);
    expect(lines[0]).toBe("line 421");
    expect(lines[79]).toBe("line 500");
  });

  it("caps the tail at 8,000 characters", async () => {
    const { outputTail } = await run("printf '%09000d\\n' 7");
    expect(outputTail).toHaveLength(8000);
    expect(outputTail.endsWith("07")).toBe(true);
  });

  it("does not hang on a command that reads standard input", async () => {
    expect(await run("cat; read answer")).toMatchObject({ status: "fail" });
  });

  it("hides secrets from the command and sets CI", async () => {
    vi.stubEnv("MY_SECRET_TOKEN", "hidden");
    vi.stubEnv("lower_password", "hidden");
    vi.stubEnv("HARMLESS", "visible");
    const { outputTail } = await run('echo "[$MY_SECRET_TOKEN$lower_password] $HARMLESS $CI"');
    expect(outputTail).toBe("[] visible true");
  });

  it("accepts a time limit longer than a timer can hold", async () => {
    expect(await run("sleep 0.1", 1e10)).toMatchObject({ status: "pass" });
  });

  it("rejects when the command cannot be started", async () => {
    const missing = join(await makeRepo(), "missing");
    await expect(runCommand("echo hi", missing, 5)).rejects.toThrow('Could not start "echo hi"');
  });
});
