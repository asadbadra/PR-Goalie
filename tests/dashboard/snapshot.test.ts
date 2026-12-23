import { describe, expect, it } from "vitest";
import { parseLog } from "../../src/dashboard/parse-log.js";
import { buildSnapshot } from "../../src/dashboard/snapshot.js";
import type { PrResult } from "../../src/types.js";
import { input, logOf, night, results, stamp, T0, withLog } from "./fixture.js";

const agent = (snapshot: ReturnType<typeof buildSnapshot>, id: string) =>
  snapshot.agents.find((card) => card.id === id)!;

describe("a running night", () => {
  const snapshot = buildSnapshot(input());

  it("tells who, how long and how it is going", () => {
    expect(snapshot.night).toMatchObject({
      status: "running",
      repo: "acme/widgets",
      mode: "real",
      folder: "2026-12-21",
      startedAt: "2026-12-21T21:00:00.000Z",
      deadline: "2026-12-22T03:00:00.000Z",
      timeLeftSec: 6 * 3600 - 600,
      lastHeartbeatAgeSec: 20,
      banner: null,
      pausedUntil: null,
      resumed: null,
    });
    expect(snapshot.message).toBeNull();
  });

  it("counts the queue and the verdicts", () => {
    expect(snapshot.counts).toEqual({
      queued: 2, inProgress: 1, ready: 1, repaired: 1, needsHuman: 0, outdated: 0, failed: 0,
    });
  });

  it("shows the pull request in hand, with its steps so far", () => {
    expect(snapshot.current).toMatchObject({
      pr: 3,
      title: null,
      step: "repair",
      // Since the last thing that happened to it, the Diagnoser's handoff at 400 s.
      stepSeconds: 200,
      link: "https://github.com/acme/widgets/pull/3",
    });
    expect(snapshot.current?.steps.map(({ name, status }) => `${name}:${status}`)).toEqual([
      "sync:done", "check:failed", "publish:done", "sonar:done",
      "repair:current", "republish:pending", "resonar:pending", "verdict:pending",
    ]);
    expect(snapshot.current?.steps[1]).toMatchObject({ result: "fail", seconds: 20 });
  });

  it("has the Fixer working while the Reviewer waits for it", () => {
    expect(agent(snapshot, "diagnoser")).toMatchObject({
      state: "idle",
      lastAction: "Diagnosed PR 3: pr-bug: Same unused variable.",
    });
    expect(agent(snapshot, "fixer")).toMatchObject({
      state: "working",
      pr: 3,
      lastAction: 'Tirion on PR 2 succeeded: Removed the "x" variable.',
    });
    expect(agent(snapshot, "reviewer")).toMatchObject({
      state: "waiting",
      pr: 3,
      lastAction: "Approved the repair of PR 2",
    });
    expect(agent(snapshot, "reporter")).toMatchObject({ state: "idle", lastAction: null });
  });

  it("has the Diagnoser working until it has handed over", () => {
    const entries = input().entries.filter(({ step, pr }) => !(pr === 3 && step === "handoff"));
    const early = buildSnapshot(input({ entries }));
    expect(agent(early, "diagnoser")).toMatchObject({ state: "working", pr: 3 });
    expect(agent(early, "fixer")).toMatchObject({ state: "waiting" });
  });

  it("lists handoffs newest first, with the first one's reason", () => {
    expect(snapshot.handoffs.map(({ pr, from, to }) => `${pr} ${from}>${to}`)).toEqual([
      "3 diagnoser>fixer",
      "2 diagnoser>fixer",
    ]);
    expect(snapshot.handoffs[1]).toMatchObject({ reason: "pr-bug: A variable is unused.", overruled: null });
  });

  it("reports the budgets, the lessons and the pull requests", () => {
    expect(snapshot.budgets).toEqual({
      tirionHour: { used: 1, limit: 4 },
      tirionNight: { used: 1, limit: 20 },
      modelCalls: { used: 3, limit: 1500 },
    });
    expect(snapshot.lessons.stored).toEqual([
      {
        pr: 2,
        text: "lint (unused variable): Cause: pr-bug. Fixed: The variable was removed.",
        time: stamp(201),
      },
    ]);
    expect(snapshot.lessons.used).toEqual([]);
    expect(snapshot.pulls.map(({ pr, verdict, state, minutes }) => [pr, verdict, state, minutes])).toEqual([
      [1, "ready", "done", 0],
      [2, "repaired", "done", 3],
      [3, null, "in_progress", null],
      [4, null, "pending", null],
      [5, null, "pending", null],
    ]);
    expect(snapshot.blocked).toEqual([]);
    expect(snapshot.needsHuman).toEqual([]);
  });

  it("ends the log tail at 50 lines, as they were written", () => {
    const lines = Array.from({ length: 80 }, (_, index) => `line ${index}`);
    const tail = buildSnapshot(input({ lines })).logTail;
    expect(tail).toHaveLength(50);
    expect(tail.at(-1)).toBe("line 79");
  });
});

describe("other states of a night", () => {
  it("is paused while Tirion's limit holds repairs back", () => {
    const until = new Date(T0 + 900_000).toISOString();
    const log = withLog(
      [590, 'pr=3 step=tirion mode=real result=failed duration_sec=3 summary="You have hit your usage limit."'],
      [591, `pr=3 step=repairs-paused until=${until}`],
      [592, "heartbeat pending=2 in_progress=1 done=2 failed=0"],
    );
    const snapshot = buildSnapshot(input({ ...log, night: { ...night, pausedUntil: until } }));
    expect(snapshot.night).toMatchObject({ status: "paused", pausedUntil: until });
    expect(snapshot.night.banner).toContain(until);
    expect(agent(snapshot, "fixer")).toMatchObject({
      state: "blocked",
      reason: `Repairs resume at [[datetime:${until}]]`,
    });
    expect(snapshot.blocked.map(({ kind, active, until: at }) => [kind, active, at])).toEqual([
      ["tirion-paused", true, until],
      ["tirion-failed", false, null],
    ]);
  });

  it("works out a pause from the log alone, and ends it when repairs resume", () => {
    const until = new Date(T0 + 900_000).toISOString();
    const paused = withLog([591, `pr=3 step=repairs-paused until=${until}`]);
    expect(buildSnapshot(input({ ...paused, night: null })).night.status).toBe("paused");
    const resumed = withLog(
      [591, `pr=3 step=repairs-paused until=${until}`],
      [595, "pr=4 step=repairs-resumed"],
    );
    expect(buildSnapshot(input({ ...resumed, night: null })).night.status).toBe("running");
  });

  it("says where a night resumed after a restart", () => {
    const log = withLog(
      [595, "resumed skipped=2 resuming_pr=3 resuming_step=sonar"],
      [596, "heartbeat pending=2 in_progress=1 done=2 failed=0"],
    );
    expect(buildSnapshot(input(log)).night.resumed).toEqual({ pr: 3, step: "sonar" });
    expect(buildSnapshot(input(withLog([595, "resumed skipped=2"]))).night.resumed).toEqual({
      pr: null,
      step: null,
    });
  });

  it("is stale when the last heartbeat is over 3 minutes old", () => {
    const snapshot = buildSnapshot(input({ now: T0 + (580 + 181) * 1000 }));
    expect(snapshot.night.status).toBe("stale");
    expect(snapshot.night.banner).toContain("No heartbeat");
    expect(buildSnapshot(input({ now: T0 + (580 + 179) * 1000 })).night.status).toBe("running");
    expect(agent(snapshot, "fixer").state).toBe("idle");
  });

  it("is stopped after a stop note, and carries on after a restart", () => {
    const stopped = withLog([590, 'note="stopped by SIGTERM: the same command carries on from here"']);
    const snapshot = buildSnapshot(input(stopped));
    expect(snapshot.night.status).toBe("stopped");
    expect(snapshot.current?.pr).toBe(3);
    const again = withLog([590, 'note="stopped by SIGTERM"'], [595, "resumed skipped=2"], [596, "heartbeat pending=2"]);
    expect(buildSnapshot(input(again)).night.status).toBe("running");
  });

  it("is finished once the night says so, with nothing in hand", () => {
    const done = withLog([590, "finished pending=0 in_progress=0 done=5 failed=0"]);
    for (const changes of [{ ...done }, { night: { ...night, finishedAt: stamp(590) } }]) {
      const snapshot = buildSnapshot(input({ ...changes, now: T0 + 3_600_000 }));
      expect(snapshot.night).toMatchObject({ status: "finished", timeLeftSec: null });
      expect(snapshot.night.banner).toBe("The night is over.");
      expect(snapshot.current).toBeNull();
    }
  });

  it("has no time left once the deadline has passed", () => {
    const snapshot = buildSnapshot(input({ now: T0 + 7 * 3_600_000 }));
    expect(snapshot.night.timeLeftSec).toBe(0);
  });

  it("still gives the setup when no night has run", () => {
    const snapshot = buildSnapshot(
      input({ entries: [], lines: [], results: [], queue: null, night: null, folder: null, repo: null, mode: null }),
    );
    expect(snapshot.night).toMatchObject({
      status: "none", startedAt: null, deadline: null, timeLeftSec: null, lastHeartbeatAgeSec: null,
    });
    expect(snapshot.message).toBe("No night has run yet.");
    expect(snapshot.setup).toHaveLength(1);
    expect(snapshot.current).toBeNull();
    expect(snapshot.counts.queued).toBe(0);
    expect(snapshot.agents.every(({ state }) => state === "idle")).toBe(true);
  });

  it("follows the pull request in hand without a queue file, and counts from the heartbeat", () => {
    const snapshot = buildSnapshot(input({ queue: null }));
    expect(snapshot.current?.pr).toBe(3);
    expect(snapshot.counts).toMatchObject({ queued: 2, inProgress: 1, failed: 0 });
    const settled = withLog([590, "pr=3 step=failed reason=boom"]);
    expect(buildSnapshot(input({ queue: null, ...settled })).current).toBeNull();
  });

  it("counts from the log alone when there is no night file, without a limit it has seen", () => {
    const entries = input().entries.filter(({ step }) => step !== "budget");
    const snapshot = buildSnapshot(input({ night: null, entries }));
    expect(snapshot.budgets.tirionNight).toEqual({ used: 0, limit: 20 });
    expect(snapshot.budgets.modelCalls).toEqual({ used: 3, limit: 1500 });
  });

  it("counts only the Tirion runs of the last hour against the hourly limit", () => {
    const runs = [stamp(-4000), stamp(-100), stamp(10)];
    const snapshot = buildSnapshot(input({ night: { ...night, tirionRuns: runs } }));
    expect(snapshot.budgets.tirionHour.used).toBe(2);
    expect(snapshot.budgets.tirionNight.used).toBe(3);
  });
});

describe("a log with lines that have fields missing", () => {
  const sparse = logOf(
    [0, "started queued=1"],
    [1, "pr=7 step=sync"],
    [2, "pr=7 step=handoff"],
    [3, "pr=7 step=handoff from=reviewer"],
    [4, "pr=7 step=tirion result=failed"],
    [5, "pr=7 step=tirion result=not-started"],
    [6, "step=repairs-paused"],
    [7, "pr=7 step=lesson-stored"],
    [8, "step=lesson-used"],
    [9, "pr=7 step=budget"],
    [10, "pr=7 step=repair"],
    [11, "heartbeat"],
  );

  it("still gives a snapshot, with empty text where the log said nothing", () => {
    const odd: PrResult = { ...results[0]!, pr: 8, startedAt: "never", finishedAt: "never" };
    const snapshot = buildSnapshot(
      input({ entries: parseLog(sparse), results: [odd], queue: null, night: null, now: T0 + 30_000 }),
    );
    expect(snapshot.handoffs.map(({ from, to, reason, pr }) => [from, to, reason, pr])).toEqual([
      ["reviewer", "", "", 7],
      ["", "", "", 7],
    ]);
    expect(snapshot.pulls).toMatchObject([{ pr: 8, minutes: null }]);
    expect(snapshot.lessons.stored).toEqual([{ pr: 7, text: "", time: stamp(7) }]);
    expect(snapshot.lessons.used).toEqual([{ pr: 0, fromPr: null, text: "", time: stamp(8) }]);
    expect(snapshot.blocked.map(({ kind }) => kind)).toEqual(["tirion-paused", "tirion-failed", "reviewer-veto"]);
    expect(snapshot.blocked[1]?.reason).toBe("Tirion run failed: no summary");
    expect(snapshot.budgets).toEqual({
      tirionHour: { used: 0, limit: 4 },
      tirionNight: { used: 0, limit: 20 },
      modelCalls: { used: 0, limit: 1500 },
    });
    expect(agent(snapshot, "fixer").lastAction).toBe("Tirion did not start on PR 7: ");
    expect(agent(snapshot, "diagnoser").lastAction).toBeNull();
  });

  it("words a Tirion run that has no result and no summary", () => {
    const entries = parseLog(logOf([0, "started queued=1"], [1, "pr=7 step=tirion mode=real"], [2, "heartbeat"]));
    const snapshot = buildSnapshot(input({ entries, now: T0 + 30_000 }));
    expect(agent(snapshot, "fixer").lastAction).toBe("Tirion on PR 7 : ");
  });

  it("has no pull request for a reviewer action that names none", () => {
    const entries = parseLog(
      logOf([0, "started queued=1"], [1, "step=handoff from=reviewer to=fixer reason=x"], [2, "heartbeat"]),
    );
    expect(agent(buildSnapshot(input({ entries, now: T0 + 30_000 })), "reviewer").lastAction).toBe(
      "Sent  back to the Fixer: x",
    );
  });
});

describe("what needs attention", () => {
  const needsHuman: PrResult = {
    pr: 4,
    verdict: "needs-human",
    reason: "failing on the pull request but not on main: test",
    checks: [],
    startedAt: stamp(420),
    finishedAt: stamp(500),
  };

  it("links every pull request that needs a person", () => {
    const snapshot = buildSnapshot(input({ results: [...results, needsHuman] }));
    expect(snapshot.needsHuman).toEqual([
      { pr: 4, reason: needsHuman.reason, link: "https://github.com/acme/widgets/pull/4" },
    ]);
    expect(snapshot.counts.needsHuman).toBe(1);
    expect(buildSnapshot(input({ results: [needsHuman], repo: null })).needsHuman[0]?.link).toBeNull();
  });

  it("lists the newest pull request that needs a person first", () => {
    const older = { ...needsHuman, pr: 6, finishedAt: stamp(300) };
    const snapshot = buildSnapshot(input({ results: [older, needsHuman] }));
    expect(snapshot.needsHuman.map(({ pr }) => pr)).toEqual([4, 6]);
  });

  it("shows a repair the Reviewer vetoed, and the Reviewer's last action", () => {
    const log = withLog(
      [530, 'pr=4 step=handoff from=reviewer to=human reason="It hides the bug."'],
      [531, "pr=4 step=repair result=repaired cause=pr-bug approved=false duration_sec=9"],
    );
    const snapshot = buildSnapshot(input(log));
    expect(snapshot.blocked).toEqual([
      {
        kind: "reviewer-veto", pr: 4, time: stamp(530), reason: "It hides the bug.", active: false, until: null,
      },
    ]);
    expect(agent(snapshot, "reviewer").lastAction).toBe("Handed PR 4 to a human: It hides the bug.");
    const back = withLog([530, 'pr=4 step=handoff from=reviewer to=fixer reason="Try again."']);
    expect(agent(buildSnapshot(input(back)), "reviewer").lastAction).toBe(
      "Sent PR 4 back to the Fixer: Try again.",
    );
  });

  it("shows a failed Tirion run, but not a stand-in's", () => {
    const log = withLog([
      530,
      'pr=4 step=tirion mode=real result=timed_out duration_sec=900 summary="Ran out of time."',
    ]);
    expect(buildSnapshot(input(log)).blocked).toMatchObject([
      { kind: "tirion-failed", pr: 4, reason: "Tirion run timed_out: Ran out of time." },
    ]);
    expect(buildSnapshot(input({ ...log, mode: "fake" })).blocked).toEqual([]);
  });

  it("shows the repair budget being used, and blocks the Fixer", () => {
    const log = withLog([
      530,
      "pr=4 step=tirion result=not-started reason=\"repair budget used\"",
    ]);
    const snapshot = buildSnapshot(input(log));
    expect(snapshot.blocked).toMatchObject([{ kind: "budget-used", pr: 4, reason: "Repair budget used." }]);
    expect(agent(snapshot, "fixer")).toMatchObject({ state: "blocked", reason: "Repair budget used" });
    expect(agent(snapshot, "fixer").lastAction).toBe("Tirion did not start on PR 4: repair budget used");
  });

  it("does not call a dry run's switched off repairs a block", () => {
    const log = withLog([530, 'pr=4 step=tirion result=not-started reason="repairs are switched off"']);
    expect(buildSnapshot(input(log)).blocked).toEqual([]);
  });

  it("shows a repair that went through, and the lesson a later pull request used", () => {
    const log = withLog(
      [600, 'pr=5 step=handoff from=diagnoser to=fixer reason="x" overruled="asked for the fixer, but environment is never repaired"'],
      [601, 'pr=5 step=lesson-used from_pr=2 lesson="lint: Remove it."'],
    );
    const snapshot = buildSnapshot(input(log));
    expect(snapshot.lessons.used).toEqual([{ pr: 5, fromPr: 2, text: "lint: Remove it.", time: stamp(601) }]);
    expect(snapshot.handoffs[0]).toMatchObject({
      pr: 5,
      overruled: "asked for the fixer, but environment is never repaired",
    });
    expect(agent(snapshot, "diagnoser").lastAction).toContain("(asked for the fixer");
  });

  it("notes the report once it exists", () => {
    const snapshot = buildSnapshot(input({ reportAt: "2026-12-21T21:09:00.000Z" }));
    expect(agent(snapshot, "reporter").lastAction).toBe("Wrote the report at [[datetime:2026-12-21T21:09:00.000Z]]");
  });

  it("marks the steps of a pull request that was finished, skipped or failed", () => {
    const text = logOf(
      [0, "pr=9 step=sync result=unresolved duration_sec=1"],
      [1, "pr=9 step=check result=skipped"],
      [2, "pr=9 step=publish result=skipped"],
      [3, "pr=9 step=sonar result=not-analysed"],
    );
    const snapshot = buildSnapshot(
      input({ entries: parseLog(text), queue: [{ pr: 9, status: "in_progress" }] }),
    );
    expect(snapshot.current?.steps.map(({ name, status }) => `${name}:${status}`)).toEqual([
      "sync:failed", "check:skipped", "publish:skipped", "sonar:failed",
      "repair:current", "republish:pending", "resonar:pending", "verdict:pending",
    ]);
  });

  it("shows only the latest version of a pull request that was synced again", () => {
    const text = logOf(
      [0, "pr=9 step=sync result=merged"],
      [1, "pr=9 step=check result=fail"],
      [50, "pr=9 step=sync result=up-to-date"],
    );
    const snapshot = buildSnapshot(input({ entries: parseLog(text), queue: [{ pr: 9, status: "in_progress" }] }));
    expect(snapshot.current?.step).toBe("check");
  });
});
