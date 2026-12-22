import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSource, newestRun } from "../../src/dashboard/source.js";
import { logOf, night, queue, results, runningLog, T0 } from "./fixture.js";

let dir: string;
let runsDir: string;
let stateRoot: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "goalie-dashboard-"));
  runsDir = join(dir, "runs");
  stateRoot = join(dir, "state");
  mkdirSync(join(runsDir, "2026-12-21"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (path: string, text: string) => writeFileSync(path, text);
const source = (runDir: string | null = join(runsDir, "2026-12-21"), now = T0 + 600_000) =>
  createSource({ runDir, runsDir, stateRoot, hours: 6, env: { MAX_TIRION_RUNS_PER_HOUR: "9", PATH: "" }, now: () => now });

function writeNight(name = "acme%2Fwidgets-real", folder = "2026-12-21") {
  const state = join(stateRoot, "nights", name);
  mkdirSync(state, { recursive: true });
  write(join(state, "night.json"), JSON.stringify({ ...night, folder }));
  write(join(state, "queue.json"), JSON.stringify({ entries: queue }));
}

describe("createSource", () => {
  it("reads the night's files into a snapshot", async () => {
    const run = join(runsDir, "2026-12-21");
    write(join(run, "night-shift.log"), runningLog());
    write(join(run, "results.json"), JSON.stringify(results));
    write(join(run, "report.md"), "# report\n");
    writeNight();
    const snapshot = await source()();
    expect(snapshot.night).toMatchObject({ status: "running", repo: "acme/widgets", mode: "real" });
    expect(snapshot.current?.pr).toBe(3);
    expect(snapshot.counts).toMatchObject({ ready: 1, repaired: 1, queued: 2 });
    expect(snapshot.agents.find(({ id }) => id === "reporter")?.lastAction).toMatch(/^Wrote the report at /);
    expect(snapshot.budgets.tirionHour.limit).toBe(4);
    expect(snapshot.setup.find(({ id }) => id === "runs")?.status).toBe("ok");
    expect(snapshot.logTail.length).toBeGreaterThan(10);
  });

  it("shows each cell's receipt, passing over ones it cannot read", async () => {
    const run = join(runsDir, "2026-12-21");
    write(join(run, "night-shift.log"), runningLog());
    write(join(run, "results.json"), JSON.stringify(results));
    writeNight();
    mkdirSync(join(run, "receipts"));
    write(join(run, "receipts", "pr-1.json"), JSON.stringify({ pr: 1, startedAt: "a", finishedAt: "b", lessonsUsed: 2 }));
    write(join(run, "receipts", "pr-2.json"), "{");
    write(join(run, "receipts", "pr-1.md"), "# not read");
    write(join(run, "merge-order.json"), JSON.stringify({ prs: [1], pairsChecked: 0, capped: null, conflicts: [], free: [1], groups: [], order: [1] }));
    writeNight();
    write(join(stateRoot, "nights", "acme%2Fwidgets-real", "night.json"), JSON.stringify({ ...night, folder: "2026-12-21", finishedAt: night.startedAt }));
    expect((await source()()).hive.mergeOrder?.summary).toBe("1 of 1 can be merged in any order.");
    const { details } = (await source()()).hive;
    expect(details.find(({ pr }) => pr === 1)?.receipt?.rows).toContainEqual(["Lessons used", "2"]);
    expect(details.find(({ pr }) => pr === 2)?.receipt).toBeNull();
  });

  it("takes the limits from the environment when the log has not shown them", async () => {
    const run = join(runsDir, "2026-12-21");
    write(join(run, "night-shift.log"), logOf([0, "started queued=1"]));
    expect((await source()()).budgets.tirionHour.limit).toBe(9);
  });

  it("still works with a log that is not there yet, and with damaged files", async () => {
    const run = join(runsDir, "2026-12-21");
    const snapshot = await source()();
    expect(snapshot.night.status).toBe("stale");
    write(join(run, "results.json"), "{");
    writeNight();
    write(join(stateRoot, "nights", "acme%2Fwidgets-real", "queue.json"), "[");
    expect((await source()()).pulls).toEqual([]);
  });

  it("does not mix up nights, and finds none for an unknown folder", async () => {
    writeNight("other%2Frepo-fake", "2026-12-20");
    mkdirSync(join(runsDir, "2026-12-20"));
    expect((await source(join(runsDir, "2026-12-20"))()).night).toMatchObject({
      repo: "other/repo",
      mode: "fake",
    });
    expect((await source()()).night.repo).toBeNull();
  });

  it("reads the log again only when its size or modified time changes", async () => {
    const file = join(runsDir, "2026-12-21", "night-shift.log");
    const first = logOf([0, "started queued=1"], [5, "heartbeat pending=1"]);
    write(file, first);
    utimesSync(file, 1000, 1000);
    const snapshot = source();
    expect((await snapshot()).night.lastHeartbeatAgeSec).toBe(595);

    // Same size, same time: a copy that was read before is used.
    write(file, logOf([0, "started queued=1"], [9, "heartbeat pending=1"]));
    utimesSync(file, 1000, 1000);
    expect((await snapshot()).night.lastHeartbeatAgeSec).toBe(595);

    utimesSync(file, 2000, 2000);
    expect((await snapshot()).night.lastHeartbeatAgeSec).toBe(591);
  });

  it("looks for programs without running them, also in folders that are not there", async () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    write(join(bin, "gh"), "#!/bin/sh\necho ran > ran.txt\n");
    const env = { PATH: `${join(dir, "nothing")}:${bin}` };
    const snapshot = await createSource({
      runDir: null, runsDir, stateRoot, hours: 6, env, now: () => T0,
    })();
    const status = (id: string) => snapshot.setup.find((item) => item.id === id)?.status;
    expect(status("gh")).toBe("ok");
    expect(status("tirion")).toBe("missing");
    expect(existsSync(join(dir, "ran.txt"))).toBe(false);
  });

  it("shows the setup and no night when nothing has run", async () => {
    rmSync(runsDir, { recursive: true });
    const snapshot = await source(null)();
    expect(snapshot.night.status).toBe("none");
    expect(snapshot.message).toBe("No night has run yet.");
    expect(snapshot.setup.find(({ id }) => id === "runs")?.status).toBe("missing");
  });

  it("changes nothing on disk", async () => {
    const run = join(runsDir, "2026-12-21");
    write(join(run, "night-shift.log"), runningLog());
    writeNight();
    await source()();
    await source(null)();
    const before = (await import("node:fs")).readdirSync(dir, { recursive: true }).sort();
    expect(before).toEqual(
      [
        "runs", "runs/2026-12-21", "runs/2026-12-21/night-shift.log", "state", "state/nights",
        "state/nights/acme%2Fwidgets-real", "state/nights/acme%2Fwidgets-real/night.json",
        "state/nights/acme%2Fwidgets-real/queue.json",
      ].sort(),
    );
  });
});

describe("newestRun", () => {
  it("picks the last night by name, a second night of a date after the first", async () => {
    for (const name of ["2026-12-20", "2026-12-21-2", "2026-12-19"]) mkdirSync(join(runsDir, name));
    write(join(runsDir, "2027-01-01.txt"), "not a folder");
    expect(await newestRun(runsDir)).toBe(join(runsDir, "2026-12-21-2"));
  });

  it("gives null for an empty or missing runs folder", async () => {
    rmSync(join(runsDir, "2026-12-21"), { recursive: true });
    expect(await newestRun(runsDir)).toBeNull();
    expect(await newestRun(join(dir, "nothing"))).toBeNull();
  });
});
