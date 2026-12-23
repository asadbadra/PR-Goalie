import { describe, expect, it, vi } from "vitest";
import type { Night } from "../src/night/night.js";
import { main, splitStartArgs } from "../src/start.js";

const env = { SONAR_PROJECT_KEY: "key" };

describe("splitStartArgs", () => {
  it("takes the dashboard's port out, and leaves the rest to the night", () => {
    expect(splitStartArgs(["--repo", "crew/target", "--port", "5000", "--hours", "2"])).toEqual({
      nightArgs: ["--repo", "crew/target", "--hours", "2"],
      port: 5000,
    });
    expect(splitStartArgs(["--port=4400"])).toEqual({ nightArgs: [], port: 4400 });
    expect(splitStartArgs(["--repo", "crew/target"]).port).toBe(4317);
  });

  it.each([[["--port"]], [["--port", "--repo"]], [["--port", "0"]], [["--port=x"]]])("refuses %j", (args) => {
    expect(() => splitStartArgs(args)).toThrow("--port");
  });
});

function fakes({ failDashboard = false, failNight = false } = {}) {
  const order: string[] = [];
  let onSignal: ((signal: string) => Promise<void>) | undefined;
  const night: Night = {
    runDir: "runs/2026-12-22",
    run: vi.fn(async () => {
      order.push("night ran");
      if (failNight) throw new Error("gh is not signed in");
    }),
    stop: vi.fn(async (signal: string) => {
      order.push(`night stopped by ${signal}`);
    }),
  };
  const close = vi.fn(async () => {
    order.push("dashboard closed");
  });
  const openNight = vi.fn(async () => night);
  const startDashboard = vi.fn(async () => {
    if (failDashboard) throw new Error("EADDRINUSE");
    order.push("dashboard started");
    return { url: "http://127.0.0.1:4317", close };
  });
  const printed: string[] = [];
  const errors: string[] = [];
  const deps = {
    env,
    openNight,
    startDashboard,
    tirionAvailable: false,
    onSignals: (stop: (signal: string) => Promise<void>) => {
      onSignal = stop;
    },
    print: (line: string) => printed.push(line),
    printError: (line: string) => errors.push(line),
  };
  return { deps, order, night, close, openNight, startDashboard, printed, errors, signal: () => onSignal };
}

describe("the start command", () => {
  it("starts the night and the dashboard together, prints the link, and stops the dashboard at the end", async () => {
    const run = fakes();
    expect(await main(["--repo", "crew/target", "--port", "4317", "--hours", "2"], run.deps)).toBe(0);
    expect(run.openNight).toHaveBeenCalledWith(expect.objectContaining({ repo: "crew/target", hours: 2 }), { tirionAvailable: false });
    expect(run.startDashboard).toHaveBeenCalledWith({ runDir: "runs/2026-12-22", port: 4317, hours: 2 });
    expect(run.printed).toContain("Dashboard: http://127.0.0.1:4317");
    expect(run.order).toEqual(["dashboard started", "night ran", "dashboard closed"]);
  });

  it("stops the night and then the dashboard on a signal", async () => {
    const run = fakes();
    await main(["--repo", "crew/target"], run.deps);
    await run.signal()?.("SIGINT");
    expect(run.order.slice(-2)).toEqual(["night stopped by SIGINT", "dashboard closed"]);
  });

  it("runs the night without the dashboard when the port is taken", async () => {
    const run = fakes({ failDashboard: true });
    expect(await main(["--repo", "crew/target"], run.deps)).toBe(0);
    expect(run.errors[0]).toContain("The dashboard could not start, so the night runs without it: EADDRINUSE");
    expect(run.order).toEqual(["night ran"]);
  });

  it("closes the dashboard when the night fails, and returns 1", async () => {
    const run = fakes({ failNight: true });
    expect(await main(["--repo", "crew/target"], run.deps)).toBe(1);
    expect(run.errors[0]).toContain("The night could not run: gh is not signed in");
    expect(run.close).toHaveBeenCalled();
  });

  it("prints the usage for --help and for a mistake", async () => {
    const help = fakes();
    expect(await main(["--help"], help.deps)).toBe(0);
    expect(help.printed[0]).toContain("--port <n>");
    expect(help.printed[0]).toContain("--tirion real|fake|off");
    const wrong = fakes();
    expect(await main([], wrong.deps)).toBe(2);
    expect(wrong.errors[0]).toContain("--repo is required");
    expect(wrong.openNight).not.toHaveBeenCalled();
  });
});
