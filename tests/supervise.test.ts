import { describe, expect, it } from "vitest";
import { type Exit, supervise, USAGE_EXIT } from "../src/supervise.js";

/** A night's process that ends as each of `exits` says, in turn. */
function setup(exits: Exit[], options: { stopAfter?: number } = {}) {
  const waits: number[] = [];
  const printed: string[] = [];
  let runs = 0;
  const run = supervise({
    runOnce: async () => {
      const exit = exits[runs] ?? { code: 0, signal: null };
      runs += 1;
      return exit;
    },
    wait: async (seconds) => void waits.push(seconds),
    print: (line) => printed.push(line),
    isStopping: () => options.stopAfter !== undefined && runs >= options.stopAfter,
  });
  return { run, waits, printed, runs: () => runs };
}

const died = (code: number | null, signal: string | null = null): Exit => ({ code, signal });

describe("supervise", () => {
  it("stops at once when the night exits with 0, and says nothing", async () => {
    const { run, waits, printed, runs } = setup([died(0)]);
    expect(await run).toBe(0);
    expect(runs()).toBe(1);
    expect(waits).toEqual([]);
    expect(printed).toEqual([]);
  });

  it("starts the night again after it dies, 20 seconds later, and says so", async () => {
    const { run, waits, printed, runs } = setup([died(1), died(null, "SIGKILL"), died(0)]);
    expect(await run).toBe(0);
    expect(runs()).toBe(3);
    expect(waits).toEqual([20, 20]);
    expect(printed[0]).toContain("exited with code 1. Starting it again in 20 seconds (restart 1 of 30)");
    expect(printed[1]).toContain("was stopped by SIGKILL. Starting it again in 20 seconds (restart 2 of 30)");
    expect(printed[2]).toBe("The night finished (the process exited with 0, after 2 restarts).");
  });

  it("gives up after 30 restarts, and returns the last exit code", async () => {
    const { run, waits, printed, runs } = setup(Array.from({ length: 40 }, () => died(7)));
    expect(await run).toBe(7);
    expect(runs()).toBe(31);
    expect(waits).toHaveLength(30);
    expect(printed.at(-1)).toContain("started again 30 times and is not started again");
  });

  it("does not start again after a mistake in the arguments", async () => {
    const { run, waits, runs } = setup([died(USAGE_EXIT)]);
    expect(await run).toBe(USAGE_EXIT);
    expect(runs()).toBe(1);
    expect(waits).toEqual([]);
  });

  it("does not start again once it was asked to stop", async () => {
    const { run, waits, printed, runs } = setup([died(130, "SIGINT")], { stopAfter: 1 });
    expect(await run).toBe(130);
    expect(runs()).toBe(1);
    expect(waits).toEqual([]);
    expect(printed[0]).toContain("is not started again");
  });

  it("counts a process that ended without a code as a failure", async () => {
    const { run } = setup([died(null, "SIGTERM")], { stopAfter: 1 });
    expect(await run).toBe(1);
  });
});
