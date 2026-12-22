import { describe, expect, it } from "vitest";
import { beeName, hiveName } from "../../src/dashboard/hive.js";
import type { ChainCheck } from "../../src/log/chain.js";
import { parseLog } from "../../src/dashboard/parse-log.js";
import { buildSnapshot, durationText } from "../../src/dashboard/snapshot.js";
import type { PrResult } from "../../src/types.js";
import { input, logOf, night, results, stamp, T0, withLog } from "./fixture.js";

const hiveOf = (...changes: Parameters<typeof input>) => buildSnapshot(input(...changes)).hive;
const headline = (hive: ReturnType<typeof hiveOf>) =>
  `${hive.headline.before}[${hive.headline.highlight}]${hive.headline.after}`;

const human = (pr: number, reason: string): PrResult => ({
  pr,
  verdict: "needs-human",
  reason,
  checks: [],
  startedAt: stamp(400),
  finishedAt: stamp(450),
});

describe("the names", () => {
  it("puts the bee first and keeps the role", () => {
    expect(hiveName("diagnoser")).toBe("Nurse · Diagnoser");
    expect(hiveName("fixer")).toBe("Builder · Fixer (Tirion)");
    expect(hiveName("reviewer")).toBe("Guard · Reviewer");
    expect(hiveName("reporter")).toBe("Dancer · Reporter");
    expect(hiveName("queen")).toBe("Queen · runs the night");
    expect(hiveName("stranger")).toBe("stranger");
    expect(beeName("human")).toBe("you");
    expect(beeName("constructor")).toBe("constructor");
  });

  it("writes durations the way the page shows them", () => {
    expect([durationText(41), durationText(200), durationText(6540)]).toEqual(["41 s", "3 min", "1 h 49 min"]);
  });
});

describe("the headline", () => {
  it("counts a running night", () => {
    expect(headline(hiveOf())).toBe(
      "2 of 5 pull requests are done. 1 is ready, 1 was repaired, and []none need you.",
    );
    expect(hiveOf().pill).toBe("The hive is working");
  });

  it("highlights the ones that need you, and counts the outdated", () => {
    const more = [...results, human(3, "conflicts with main are unresolved"), { ...human(4, "x"), verdict: "outdated" as const }];
    expect(headline(hiveOf({ results: more }))).toBe(
      "4 of 5 pull requests are done. 1 is ready, 1 was repaired, 1 was outdated, and [1 needs you].",
    );
  });

  it("says why and until when for a paused night, and raises the banner", () => {
    const until = new Date(T0 + 900_000).toISOString();
    const hive = hiveOf({ ...withLog([592, "heartbeat pending=2"]), night: { ...night, pausedUntil: until } });
    expect(headline(hive)).toMatch(/^Repairs are paused until 21:15 UTC: Tirion's usage limit .* 2 of 5/);
    expect(hive.alert).toContain("Repairs are paused");
  });

  it("speaks of a stale night, and of a finished one", () => {
    const stale = hiveOf({ now: T0 + 1_000_000 });
    expect(headline(stale)).toMatch(/^No sign of life for 7 minutes: the night may have stopped\. 2 of 5/);
    expect(stale.alert).toContain("No heartbeat");
    const finished = hiveOf({ night: { ...night, finishedAt: stamp(590) } });
    expect(headline(finished)).toMatch(/^The night is over\. 2 of 5/);
    expect(finished.alert).toBeNull();
    const stopped = hiveOf(withLog([590, 'note="stopped by SIGTERM"']));
    expect(headline(stopped)).toMatch(/^The night was stopped/);
  });

  it("has its own sentence before any night, and for an empty comb", () => {
    const none = hiveOf({ entries: [], results: [], queue: null, night: null, folder: null });
    expect(headline(none)).toBe("No night has run yet. Start one, and this page fills in by itself.[]");
    expect(none.pill).toBe("No night yet");
    const empty = hiveOf({
      results: [], queue: [], now: T0 + 30_000, entries: parseLog(logOf([0, "started queued=0"], [5, "heartbeat"])),
    });
    expect(headline(empty)).toBe("No pull request is in the comb yet.[]");
  });
});

describe("the comb", () => {
  const hive = hiveOf();

  it("has a cell per pull request in queue order, each with a mark and a full label", () => {
    expect(hive.cells.map(({ pr, state, mark }) => `${pr}${state}${mark}`)).toEqual([
      "1ready✓", "2repaired+", "3now●", "4wait", "5wait",
    ]);
    expect(hive.cells[2]?.label).toBe("Pull request #3 is in hand, at the Repair step");
    expect(hive.cells[0]?.label).toBe("Pull request #1 is ready: honey, nothing blocks it");
    expect(hive.cells[0]?.link).toBe("https://github.com/acme/widgets/pull/1");
    expect(hive.inHand).toBe(3);
  });

  it("puts results that are not in the queue at the end", () => {
    const extra = hiveOf({ queue: null }).cells.map(({ pr }) => pr);
    expect(extra).toEqual([1, 2, 3]);
  });

  it("counts every state in the legend, outdated only when there is one", () => {
    expect(hive.legend.map(({ label, count }) => `${label} ${count}`)).toEqual([
      "Ready 1", "Repaired 1", "Needs you 0", "In hand 1", "Waiting 2",
    ]);
  });

  it("shows seven steps for a cell, with the step in hand", () => {
    const detail = (pr: number) => hive.details.find((one) => one.pr === pr)!;
    expect(detail(3).steps.map(({ name, mark }) => `${name}${mark}`)).toEqual([
      "Fetch✓", "Check!", "Publish✓", "Gate✓", "Repair●", "Recheck6", "Verdict7",
    ]);
    expect(detail(3)).toMatchObject({ summary: "At the Repair step · 3 min", message: "Nurse → Builder: pr-bug: Same unused variable." });
    expect(detail(2).steps.map(({ status }) => status)).toEqual([
      "done", "failed", "done", "failed", "done", "done", "done",
    ]);
    expect(detail(2).summary).toBe("nothing blocks it after the crew's repair");
    expect(detail(5)).toMatchObject({ summary: "Waiting at the entrance.", message: null });
  });

  it("calls a step skipped only when all its steps were", () => {
    const text = logOf(
      [0, "pr=9 step=sync result=unresolved"],
      [1, "pr=9 step=republish result=skipped"],
      [2, "pr=9 step=resonar result=skipped"],
      [3, 'pr=9 step=handoff from=reviewer to=fixer reason=x overruled="but no"'],
    );
    const detail = hiveOf({ entries: parseLog(text), queue: [{ pr: 9, status: "done" }], results: [] }).details[0]!;
    expect(detail.steps[5]).toMatchObject({ name: "Recheck", status: "skipped", mark: "–" });
    expect(detail.message).toBe("Guard → Builder: x (but no)");
  });
});

describe("the colony", () => {
  it("has the Queen lead, with what she did last and who is next", () => {
    expect(hiveOf().queen).toEqual({
      name: "Queen · runs the night",
      state: "Leading",
      text: "Sent #3 to the Builder. Next in line: #4.",
    });
    const verdict = hiveOf(withLog([590, "pr=3 step=verdict result=ready"]));
    expect(verdict.queen.text).toBe("Gave #3 its verdict: ready. Next in line: #4.");
    const aside = hiveOf(withLog([590, "pr=3 step=handoff from=reviewer to=human reason=x"]));
    expect(aside.queen.text).toMatch(/^Set #3 aside for you\./);
    const back = hiveOf(withLog([590, "pr=3 step=handoff from=reviewer to=fixer reason=x"]));
    expect(back.queen.text).toMatch(/^Sent #3 back to the Builder\./);
    const none = hiveOf({ entries: [], queue: null, results: [], folder: null });
    expect(none.queen).toMatchObject({ state: "Resting", text: "Nothing has happened yet." });
  });

  it("has a room for each bee, with its state word and its last action", () => {
    const rooms = hiveOf().rooms.map(({ room, bee, state, text, count }) => ({ room, bee, state, text, count }));
    expect(rooms).toEqual([
      { room: "Entrance", bee: "", state: "Waiting", text: "2 pull requests queued", count: 2 },
      { room: "Landing board", bee: "Scout", state: "Resting", text: "Brought in #3: fetch merged, checks fail, gate passed.", count: null },
      { room: "Nursery", bee: "Nurse", state: "Resting", text: "Diagnosed PR 3: pr-bug: Same unused variable.", count: null },
      { room: "Workshop", bee: "Builder", state: "Working", text: "Repairing #3 · 3 min", count: null },
      { room: "Gate", bee: "Guard", state: "Waiting", text: "Waiting for the repair of #3", count: null },
    ]);
  });

  it("has the Scout working on its steps, and the Builder blocked while repairs are paused", () => {
    const scouting = hiveOf({ ...withLog([590, "pr=4 step=sync result=merged"]), queue: [{ pr: 4, status: "in_progress" }] });
    expect(scouting.rooms[1]).toMatchObject({ state: "Working", text: "On #4: the Check step · 10 s" });
    const until = new Date(T0 + 900_000).toISOString();
    const paused = hiveOf({ ...withLog([592, "heartbeat"]), night: { ...night, pausedUntil: until } });
    expect(paused.rooms[3]).toMatchObject({ state: "Blocked", text: `Repairs resume at ${until}` });
    const empty = hiveOf({ entries: parseLog(logOf([0, "started queued=0"], [5, "heartbeat"])), queue: [] });
    expect(empty.rooms[1]?.text).toBe("Nothing brought in yet.");
    expect(empty.rooms[0]?.state).toBe("Resting");
  });

  it("has the Dancer say when the report is due, and link it once it exists", () => {
    expect(hiveOf().dancer).toEqual({
      name: "Dancer · Reporter",
      text: "Will write the morning report at 03:00 UTC.",
      reportDue: "2026-12-22T03:00:00.000Z",
      reportLink: null,
    });
    const written = hiveOf({ reportAt: "2026-12-21T21:09:00.000Z" }).dancer;
    expect(written).toMatchObject({ text: "Wrote the report at 21:09 UTC.", reportLink: "/report.md" });
    const none = hiveOf({ entries: [], night: null, folder: null }).dancer;
    expect(none.text).toBe("Writes the morning report when the night ends.");
  });
});

describe("set aside for you", () => {
  it("groups the pull requests by reason, and keeps the main groups when they are empty", () => {
    const set = [
      human(11, "conflicts with main are unresolved"),
      human(12, "repairs are switched off; conflicts with main are unresolved"),
      human(13, "the SonarQube gate failed: new_bugs is 1 (threshold 0)"),
      human(14, "the Guard's rule refused the repair: a test file was deleted"),
      human(15, "the Reviewer vetoed the repair: It hides the bug."),
      human(16, "repair budget used; failing on the pull request but not on main: lint"),
      human(17, "the repair gave up after 3 attempts, still failing: lint"),
      human(18, "could not be processed: boom"),
    ];
    const groups = hiveOf({ results: set, repo: null }).aside.map(({ kind, prs }) => [kind, prs.map(({ pr }) => pr)]);
    expect(groups).toEqual([
      ["conflicts", [11, 12]],
      ["guard-rule", [14]],
      ["guard-reviewer", [15]],
      ["budget", [16]],
      ["builder", [17]],
      ["gate", [13]],
      ["other", [18]],
    ]);
    const quiet = hiveOf().aside;
    expect(quiet.map(({ kind }) => kind)).not.toContain("other");
    expect(quiet.every(({ prs }) => prs.length === 0)).toBe(true);
    expect(hiveOf({ results: [human(11, "conflicts with main are unresolved")] }).aside[0]?.prs).toEqual([
      { pr: 11, link: "https://github.com/acme/widgets/pull/11" },
    ]);
  });
});

describe("merge order", () => {
  it("is shown once the night has finished", () => {
    const mergeOrder = { prs: [1, 2], pairsChecked: 1, capped: null, conflicts: [[1, 2]] as [number, number][], free: [], groups: [[1, 2]], order: [1, 2] };
    expect(hiveOf({ mergeOrder }).mergeOrder).toBeNull();
    const finished = hiveOf({ mergeOrder, night: { ...night, finishedAt: stamp(590) } }).mergeOrder;
    expect(finished).toEqual({
      summary: "0 of 2 can be merged in any order.",
      groups: ["These conflict with each other: #1, #2. Merge one, then bring the others up to date."],
      order: [1, 2],
    });
  });
});

describe("hive memory and stores", () => {
  it("lists lessons with the pull requests that used them, also from earlier nights", () => {
    const hive = hiveOf(withLog(
      [590, 'pr=4 step=lesson-used from_pr=2 lesson="lint: x"'],
      [591, 'pr=5 step=lesson-used from_pr=99 lesson="old one"'],
      [592, 'pr=6 step=lesson-used from_pr=99 lesson="old one"'],
    ));
    expect(hive.memory).toEqual([
      { pr: 2, text: "lint (unused variable): Cause: pr-bug. Fixed: The variable was removed.", usedBy: [4] },
      { pr: 99, text: "old one", usedBy: [5, 6] },
    ]);
  });

  it("has chips for the setup and the restarts, and meters for the stores", () => {
    expect(hiveOf().health).toEqual({
      chips: [
        { ok: true, text: "Setup complete", help: null },
        { ok: true, text: "No restarts", help: null },
      ],
      meters: [
        { label: "Builder runs", used: 1, limit: 20, text: "1 of 20" },
        { label: "Model calls", used: 3, limit: 1500, text: "3 of 1500" },
        { label: "Time used", used: 10, limit: 360, text: "10 min" },
      ],
    });
  });

  it("says whether the log is intact, and shows flaky checks", () => {
    const check: ChainCheck = { intact: true, lines: 9, cut: 0, firstBad: null, chained: true, last: "x" };
    const chips = (logCheck: typeof check) => hiveOf({ ...withLog([590, 'pr=3 step=flaky check=lint result="failed 1 of 2 runs"']), logCheck }).health.chips;
    expect(chips(check)).toContainEqual({ ok: true, text: "Log intact", help: null });
    expect(chips({ ...check, intact: false, firstBad: 4 })).toContainEqual({
      ok: false,
      text: "Log changed: line 4 does not match its chain",
      help: "Someone or something changed the log. Check it with npm run verify-log.",
    });
    expect(chips({ ...check, intact: false, chained: false })[1]).toMatchObject({ ok: true, text: "Log not chained: 9 lines written before logs were chained" });
    expect(chips(check)).toContainEqual({ ok: true, text: "Flaky checks counted as passing: #3 lint (failed 1 of 2 runs)", help: null });
    expect(hiveOf({ logCheck: { ...check, lines: 0 } }).health.chips.map(({ text }) => text)).not.toContain("Log intact");
  });

  it("names what is missing, and where a restart took up the night", () => {
    const setup = [
      { id: "gh", label: "gh on PATH", status: "missing" as const, help: "Install gh." },
      { id: "key", label: "Model key set", status: "unknown" as const, help: "Later." },
    ];
    const resumed = withLog([595, "resumed skipped=2 resuming_pr=3 resuming_step=sonar"], [596, "resumed skipped=2"]);
    const { chips, meters } = hiveOf({ ...resumed, setup, night: { ...night, finishedAt: stamp(1200) } }).health;
    expect(chips).toEqual([
      { ok: false, text: "gh on PATH: missing", help: "Install gh." },
      { ok: true, text: "Restarted 2 times, nothing lost", help: null },
    ]);
    expect(meters[2]).toMatchObject({ used: 20, text: "20 min" });
    const once = hiveOf(withLog([595, "resumed skipped=2 resuming_pr=3 resuming_step=sonar"])).health.chips;
    expect(once[1]?.text).toBe("Restarted 1 time, last at #3 (sonar), nothing lost");
    expect(hiveOf({ night: null, entries: [], folder: null }).health.meters[2]?.used).toBe(0);
  });
});
