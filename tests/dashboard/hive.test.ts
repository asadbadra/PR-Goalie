import { describe, expect, it } from "vitest";
import { beeName, hiveName } from "../../src/dashboard/hive.js";
import type { ChainCheck } from "../../src/log/chain.js";
import { parseLog } from "../../src/dashboard/parse-log.js";
import { buildSnapshot, durationText } from "../../src/dashboard/snapshot.js";
import type { MergeAdvice } from "../../src/night/merge-order.js";
import type { PrResult } from "../../src/types.js";
import type { Receipt } from "../../src/workflow/receipt.js";
import { input, logOf, night, results, stamp, T0, withLog } from "./fixture.js";

const hiveOf = (...changes: Parameters<typeof input>) => buildSnapshot(input(...changes)).hive;
/** The marker the server sends for a time of day on the night's date; the page makes it local. */
const at = (time: string) => `[[time:2026-12-21T${time}:00.000Z]]`;
const hero = (hive: ReturnType<typeof hiveOf>) => `${hive.hero.title} | [${hive.hero.lead ?? ""}] ${hive.hero.sub}`;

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

describe("the status and the hero", () => {
  it("counts a running night, with the bee at work", () => {
    const hive = hiveOf();
    expect(hive.status).toEqual({ word: "Working", tone: "ok", detail: null });
    expect(hero(hive)).toBe("2 of 5 PRs processed | [Builder] is repairing PR #3 · nothing needs your decision.");
    expect(hive.hero.eyebrow).toMatch(/^Nightly review run · /);
  });

  it("counts the ones that need you, and the outdated as processed", () => {
    const more = [...results, human(3, "conflicts with main are unresolved"), { ...human(4, "x"), verdict: "outdated" as const }];
    expect(hero(hiveOf({ results: more }))).toMatch(/^4 of 5 PRs processed \| .*1 needs your decision\.$/);
  });

  it("says why and until when for a paused night", () => {
    const until = new Date(T0 + 900_000).toISOString();
    const hive = hiveOf({ ...withLog([592, "heartbeat pending=2"]), night: { ...night, pausedUntil: until } });
    expect(hive.status).toMatchObject({ word: `Paused until ${at("21:15")}`, tone: "warn" });
    expect(hive.status.detail).toMatch(/^Until \[\[time:[^\]]+\]\]: Tirion's usage limit/);
    expect(hero(hive)).toContain(`[Repairs paused] until ${at("21:15")}: Tirion's usage limit`);
  });

  it("speaks of a stale night, a finished one and a stopped one", () => {
    const stale = hiveOf({ now: T0 + 1_000_000 });
    expect(stale.status).toMatchObject({ word: "No sign of life", tone: "bad", detail: "No heartbeat for 7 minutes." });
    expect(hero(stale)).toMatch(/\[No sign of life\] for 7 minutes: the night may have stopped/);
    const finished = hiveOf({ night: { ...night, finishedAt: stamp(590) } });
    expect(finished.status).toEqual({ word: "Finished", tone: "done", detail: null });
    expect(hero(finished)).toBe("2 of 5 PRs processed | [The night is over] nothing needs your decision.");
    const stopped = hiveOf(withLog([590, 'note="stopped by SIGTERM"']));
    expect(stopped.status).toMatchObject({ word: "Stopped", tone: "warn" });
    expect(hero(stopped)).toMatch(/\[Stopped\] run the same command again/);
  });

  it("has its own words before any night, and for an empty comb", () => {
    const none = hiveOf({ entries: [], results: [], queue: null, night: null, folder: null });
    expect(none.status).toMatchObject({ word: "No night yet", tone: "idle" });
    expect(none.hero).toMatchObject({ eyebrow: "PR Goalie", title: "No night yet", lead: null });
    expect(none.progress).toBeNull();
    expect(none.flight).toBeNull();
    const empty = hiveOf({
      results: [], queue: [], now: T0 + 30_000, entries: parseLog(logOf([0, "started queued=0"], [5, "heartbeat"])),
    });
    expect(hero(empty)).toBe("No pull requests yet | [Watching] every pull request has a verdict, waiting for new commits · nothing needs your decision.");
  });
});

describe("watching", () => {
  const idle = { queue: [{ pr: 1, status: "done" }, { pr: 2, status: "done" }] };

  it("is the status when every pull request has a verdict and the night is alive", () => {
    const hive = hiveOf(idle);
    expect(hive.status).toMatchObject({ word: "Watching", tone: "ok" });
    expect(hero(hive)).toBe("2 of 2 PRs processed | [Watching] every pull request has a verdict, waiting for new commits · nothing needs your decision.");
    expect(hive.bees.filter(({ state }) => state === "Working")).toEqual([]);
    expect(hive.queen).toMatchObject({ state: "Watching" });
    expect(hive.report.button).toMatchObject({ enabled: true, tone: "plain" });
    expect(hive.report.final).toBe(true);
  });

  it("has the report button gold once report.md exists, even before the night's end", () => {
    const hive = hiveOf({ ...idle, reportAt: "2026-12-21T21:09:00.000Z" });
    expect(hive.report.button).toMatchObject({ tone: "gold", enabled: true });
    expect(hive.report.link).toBe("/report.md");
    expect(JSON.stringify(hive.report.button)).not.toMatch(/UTC/);
  });

  it("is Working while something is queued or in hand", () => {
    expect(hiveOf().status.word).toBe("Working");
    expect(hiveOf({ queue: [{ pr: 1, status: "done" }, { pr: 2, status: "pending" }] }).status.word).toBe("Working");
  });

  it("stays Paused while repairs wait, with the reason from the log", () => {
    const until = new Date(T0 + 900_000).toISOString();
    const hive = hiveOf({
      ...withLog([592, `pr=2 step=repairs-paused until=${until} reason="hourly repair limit" waiting=2`]),
      ...idle,
    });
    expect(hive.status.tone).toBe("warn");
    expect(hive.status.detail).toContain("the hourly limit on Tirion runs was reached");
  });
});

describe("the queue progress and the KPI cards", () => {
  it("counts the pull requests with a verdict, and never names the night's length", () => {
    expect(hiveOf().progress).toEqual({ done: 2, total: 5, percent: 40, text: "2 of 5 done" });
    const all = hiveOf({ queue: [{ pr: 1, status: "done" }, { pr: 2, status: "done" }], results });
    expect(all.progress?.text).toBe("All done · watching for changes");
    expect(JSON.stringify(all.progress)).not.toMatch(/hour|left|deadline/i);
  });

  it("counts the four cards, with the two biggest reasons and the next in line", () => {
    const set = [
      ...results,
      human(3, "conflicts with main are unresolved"),
      human(4, "conflicts with main are unresolved"),
      human(5, "the SonarQube gate failed: new_bugs is 1 (threshold 0)"),
    ];
    const kpis = hiveOf({ results: set }).kpis.map(({ key, value, hint, filter }) => [key, value, hint, filter]);
    expect(kpis).toEqual([
      ["merge", 2, "1 passed · 1 repaired", null],
      ["action", 3, "2 conflicts · 1 quality gate", "human"],
      ["active", 0, "Builder · PR #3", "now"],
      ["queued", 0, "Next: PR #4", "wait"],
    ]);
    expect(hiveOf().kpis[1]?.hint).toBe("Nothing needs you");
  });
});

describe("the stage", () => {
  it("has the five bees in order, the Builder at work", () => {
    const bees = hiveOf().bees.map(({ id, name, role, state }) => `${id} ${name} ${role} ${state}`);
    expect(bees).toEqual([
      "scout Scout fetch and check Resting",
      "nurse Nurse Diagnoser Resting",
      "builder Builder Fixer (Tirion) Working",
      "guard Guard Reviewer Waiting",
      "dancer Dancer Reporter Resting",
    ]);
    expect(hiveOf().bees[4]?.text).toBe("Writes the morning report as soon as every pull request has a verdict.");
  });

  it("has no bee at work and nothing in flight once the night has finished", () => {
    const finished = hiveOf({ night: { ...night, finishedAt: stamp(590) } });
    expect(finished.bees.filter(({ state }) => state === "Working")).toEqual([]);
    expect(finished.rooms.some(({ state }) => state === "Working")).toBe(false);
    expect(finished.flight).toBeNull();
    expect(finished.inHand).toBeNull();
  });

  it("flies the pill along the latest handoff of the cell in hand", () => {
    expect(hiveOf().flight).toEqual({ pr: 3, from: "nurse", to: "builder" });
    const back = hiveOf(withLog([590, "pr=3 step=handoff from=reviewer to=fixer reason=again"]));
    expect(back.flight).toEqual({ pr: 3, from: "guard", to: "builder" });
    expect(back.handoff).toEqual({ pr: 3, from: "Guard", to: "Builder", reason: "again" });
    const fresh = hiveOf({ ...withLog([590, "pr=4 step=sync result=merged"]), queue: [{ pr: 4, status: "in_progress" }] });
    expect(fresh.flight).toEqual({ pr: 4, from: "scout", to: "nurse" });
  });
});

describe("the activity", () => {
  it("tells the events as sentences, newest first, and leaves out heartbeats", () => {
    const activity = hiveOf().activity;
    expect(activity.length).toBeGreaterThan(0);
    expect(activity.length).toBeLessThanOrEqual(20);
    expect(activity[0]).toEqual({ time: expect.any(String), who: "Nurse", text: "Handed #3 to the Builder: pr-bug: Same unused variable." });
    expect(activity.at(-1)).toMatchObject({ who: "Queen", text: expect.stringMatching(/^Started the night with \d+ pull requests queued\.$/) });
    expect(activity.some(({ text }) => /heartbeat/.test(text))).toBe(false);
  });

  it("keeps only the last 20", () => {
    const lines = Array.from({ length: 30 }, (_, index) => [560 + index, `pr=7 step=check result=fail${index}`] as const);
    const activity = hiveOf(withLog(...lines)).activity;
    expect(activity).toHaveLength(20);
    expect(activity[0]?.text).toBe("Checked #7: fail29.");
  });

  it("writes the Guard, the Builder, pauses and lessons as sentences", () => {
    const texts = hiveOf(withLog(
      [580, "pr=3 step=guard result=refused rule=test-deleted"],
      [581, "pr=3 step=tirion result=not-started reason=signed-out"],
      [582, "step=repairs-paused until=2026-12-21T21:15:00.000Z"],
      [583, 'pr=3 step=lesson-stored lesson="keep tests"'],
      [584, "pr=3 step=verdict result=needs-human"],
    )).activity.slice(0, 5).map(({ who, text }) => `${who}: ${text}`);
    expect(texts).toEqual([
      "Queen: Gave #3 its verdict: needs-human.",
      "Hive memory: Learned from #3: keep tests",
      `Queen: Paused repairs until ${at("21:15")}.`,
      "Builder: Could not start on #3: signed-out.",
      "Guard: Refused the repair of #3: test-deleted.",
    ]);
  });
});

describe("the comb", () => {
  const hive = hiveOf();

  it("has a cell per pull request in queue order, each with a mark and a full label", () => {
    expect(hive.cells.map(({ pr, state, mark }) => `${pr}${state}${mark}`)).toEqual([
      "1ready✓", "2repaired+", "3now●", "4wait–", "5wait–",
    ]);
    expect(hive.cells[2]?.label).toBe("Pull request #3 is in hand, at the Repair step");
    expect(hive.cells[0]?.label).toBe("Pull request #1 is ready: honey, nothing blocks it");
    expect(hive.cells[0]?.link).toBe("https://github.com/acme/widgets/pull/1");
    expect(hive.inHand).toBe(3);
  });

  it("takes the title from the queue, and has none for an older queue", () => {
    const queue = [{ pr: 1, status: "done", title: "Fix <b>the</b> parser" }, { pr: 3, status: "in_progress", title: "  " }];
    const snapshot = buildSnapshot(input({ queue }));
    expect(snapshot.hive.details.map(({ pr, title }) => [pr, title])).toEqual([[1, "Fix <b>the</b> parser"], [3, null], [2, null]]);
    expect(snapshot.current?.title).toBeNull();
    expect(hive.details.every(({ title }) => title === null)).toBe(true);
  });

  it("puts results that are not in the queue at the end", () => {
    const extra = hiveOf({ queue: null }).cells.map(({ pr }) => pr);
    expect(extra).toEqual([1, 2, 3]);
  });

  it("counts every state in the legend, outdated only when there is one", () => {
    expect(hive.legend.map(({ label, count }) => `${label} ${count}`)).toEqual([
      "Ready 1", "Repaired 1", "Needs you 0", "In progress 1", "Queued 2",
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

  it("has the checks of a cell from the log, without a passing install, and flaky where it was", () => {
    const detail = (one: ReturnType<typeof hiveOf>, pr: number) => one.details.find((item) => item.pr === pr)!;
    expect(detail(hive, 3).checks).toEqual([{ name: "lint", status: "fail", note: null }]);
    expect(detail(hive, 5).checks).toEqual([]);
    const flaky = hiveOf(withLog(
      [590, "pr=3 step=check result=pass install=fail lint=pass test=timeout duration_sec=20"],
      [591, 'pr=3 step=flaky check=lint result="failed 1 of 3 runs"'],
    ));
    expect(detail(flaky, 3).checks).toEqual([
      { name: "install", status: "fail", note: null },
      { name: "lint", status: "pass", note: "flaky, failed 1 of 3" },
      { name: "test", status: "timeout", note: null },
    ]);
  });

  it("has the checks of a finished cell from its result", () => {
    const done: PrResult = {
      ...results[0]!,
      checks: [
        { name: "install", status: "pass", durationSec: 1, output: "" },
        { name: "test", status: "pass", durationSec: 9, output: "", flaky: { failed: 2, runs: 5 } },
      ] as PrResult["checks"],
    };
    expect(hiveOf({ results: [done, ...results.slice(1)] }).details[0]?.checks).toEqual([
      { name: "test", status: "pass", note: "flaky, failed 2 of 5" },
    ]);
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
    expect(paused.rooms[3]).toMatchObject({ state: "Blocked", text: `Repairs resume at [[datetime:${until}]]` });
    const empty = hiveOf({ entries: parseLog(logOf([0, "started queued=0"], [5, "heartbeat"])), queue: [] });
    expect(empty.rooms[1]?.text).toBe("Nothing brought in yet.");
    expect(empty.rooms[0]?.state).toBe("Resting");
  });

  it("has the Dancer say when the report is due, and link it once it exists", () => {
    expect(hiveOf().dancer).toEqual({
      name: "Dancer · Reporter",
      text: "Writes the morning report as soon as every pull request has a verdict.",
      reportDue: "2026-12-22T03:00:00.000Z",
      reportLink: null,
    });
    const written = hiveOf({ reportAt: "2026-12-21T21:09:00.000Z" }).dancer;
    expect(written).toMatchObject({ text: `Wrote the report at ${at("21:09")}.`, reportLink: "/report.md" });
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
      human(19, "tirion is not on PATH, so no repair was tried; failing on the pull request but not on main: lint"),
      human(18, "could not be processed: boom"),
    ];
    const groups = hiveOf({ results: set, repo: null }).aside.map(({ kind, prs }) => [kind, prs.map(({ pr }) => pr)]);
    expect(groups).toEqual([
      ["conflicts", [11, 12]],
      ["gate", [13]],
      ["guard-rule", [14]],
      ["guard-reviewer", [15]],
      ["budget", [16]],
      ["builder", [17, 19]],
      ["other", [18]],
    ]);
    expect(hiveOf().aside[0]).toMatchObject({ label: "Unresolved merge conflicts", hint: expect.any(String) });
  });

  it("puts a reason that starts with the budget under the budget, even when it mentions conflicts", () => {
    const set = [
      ...Array.from({ length: 16 }, (_, index) => human(60 + index, "conflicts with main are unresolved")),
      ...[93, 94, 95].map((pr) => human(pr, "repair budget used; conflicts with main are unresolved")),
      human(80, "the SonarQube gate failed: new_bugs is 1 (threshold 0)"),
      human(81, "the SonarQube gate failed: new_coverage is 40 (threshold 80)"),
      human(82, "the Reviewer vetoed the repair: It hides the bug."),
    ];
    const hive = hiveOf({ results: set, repo: null });
    const counts = Object.fromEntries(hive.aside.map(({ kind, prs }) => [kind, prs.map(({ pr }) => pr)]));
    expect(counts.conflicts).toHaveLength(16);
    expect(counts.budget).toEqual([93, 94, 95]);
    expect(counts.gate).toEqual([80, 81]);
    expect(counts["guard-reviewer"]).toEqual([82]);
    expect(hive.kpis[1]).toMatchObject({
      value: 22,
      hint: "16 conflicts · 3 budget used · 2 quality gate · 1 Reviewer veto",
    });
    const added = hive.kpis[1]!.hint.split(" · ").reduce((sum, part) => sum + Number.parseInt(part, 10), 0);
    expect(added).toBe(22);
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

describe("the morning report", () => {
  const finishedNight = { night: { ...night, finishedAt: stamp(590) } };

  it("keeps its button off while the night runs, and says when the report is due", () => {
    const { button, final, link } = hiveOf().report;
    expect(button).toEqual({
      label: "Morning report",
      tone: "off",
      enabled: false,
      title: "Ready once every pull request has a verdict. Shift-click for a preview so far.",
    });
    expect(final).toBe(false);
    expect(link).toBeNull();
    const none = hiveOf({ entries: [], results: [], queue: null, night: null, folder: null }).report;
    expect(none.button).toMatchObject({ tone: "off", enabled: false, title: "No night has run yet." });
  });

  it("turns the button gold once the night has finished and the report is written", () => {
    const written = hiveOf({ ...finishedNight, reportAt: "2026-12-21T21:09:00.000Z" }).report;
    expect(written.button).toEqual({ label: "Morning report", tone: "gold", enabled: true, title: `Written at ${at("21:09")}.` });
    expect(written).toMatchObject({ final: true, link: "/report.md" });
    const unwritten = hiveOf(finishedNight).report;
    expect(unwritten.button).toMatchObject({ tone: "plain", enabled: true });
    expect(unwritten.link).toBeNull();
  });

  it("has the date, the repository and the three numbers", () => {
    const more = [...results, human(3, "conflicts with main are unresolved")];
    expect(hiveOf({ results: more }).report.headline).toEqual({
      date: "2026-12-21", repo: "acme/widgets", reviewed: 3, ready: 2, needYou: 1,
    });
  });

  it("lists what can be merged, what the crew mended, and what needs you, by reason", () => {
    const more = [...results, human(3, "conflicts with main are unresolved"), human(4, "the Reviewer vetoed the repair: no")];
    const report = hiveOf({ results: more }).report;
    expect(report.ready.prs).toEqual([
      { pr: 1, link: "https://github.com/acme/widgets/pull/1", repaired: false },
      { pr: 2, link: "https://github.com/acme/widgets/pull/2", repaired: true },
    ]);
    expect(report.ready.mergeOrder).toBeNull();
    expect(report.repaired).toEqual([
      { pr: 2, link: "https://github.com/acme/widgets/pull/2", fixed: "nothing blocks it after the crew's repair" },
    ]);
    expect(report.needsYou.map(({ kind, prs }) => [kind, prs.map(({ pr }) => pr)])).toEqual([
      ["conflicts", [3]],
      ["guard-reviewer", [4]],
    ]);
    expect(report.needsYou[0]?.prs[0]?.link).toBe("https://github.com/acme/widgets/pull/3");
    expect(report.lessons).toEqual([{ pr: 2, text: expect.stringContaining("unused variable"), usedBy: [] }]);
  });

  it("says what was fixed from the diagnosis and the repair's size, else from the handoff", () => {
    const receipt = {
      pr: 2,
      diagnosis: { cause: "pr-bug", summary: "An unused variable broke lint.", repairable: true, evidence: [] },
      repair: { status: "repaired", reason: "", attempts: 1, files: 1, linesAdded: 0, linesRemoved: 1 },
    } as unknown as Receipt;
    expect(hiveOf({ receipts: [receipt] }).report.repaired[0]?.fixed).toBe("An unused variable broke lint. (1 file, +0 -1)");
    const handoff = { from: "diagnoser", to: "fixer", reason: "pr-bug: unused" };
    const handedOver = [results[0]!, { ...results[1]!, handoffs: [handoff] }] as PrResult[];
    expect(hiveOf({ results: handedOver }).report.repaired[0]?.fixed).toBe("pr-bug: unused");
  });

  it("has the merge-order advice once the night is over", () => {
    const mergeOrder = { prs: [1, 2], pairsChecked: 1, capped: null, conflicts: [[1, 2]], free: [], groups: [[1, 2]], order: [1, 2] } as MergeAdvice;
    expect(hiveOf({ mergeOrder }).report.ready.mergeOrder).toBeNull();
    const report = hiveOf({ ...finishedNight, mergeOrder }).report;
    expect(report.ready.mergeOrder?.summary).toBe("0 of 2 can be merged in any order.");
  });

  it("gives the night in numbers, with flaky checks, the log and every fallback in force", () => {
    const numbers = (hive: ReturnType<typeof hiveOf>) =>
      Object.fromEntries(hive.report.numbers.map(({ label, value }) => [label, value]));
    expect(numbers(hiveOf())).toEqual({
      Started: "[[datetime:2026-12-21T21:00:00.000Z]]",
      Ended: "still running",
      Duration: "10 min",
      Restarts: "0",
      "Tirion runs": "1 of 20",
      "Model calls": "3 of 1500",
      "Flaky checks": "none",
      Log: "not checked",
      "Fallbacks in force": "none",
    });
    const busy = hiveOf({
      ...withLog(
        [590, 'pr=3 step=flaky check=lint result="failed 1 of 3 runs"'],
        [591, 'note="FALLBACK: tirion is not on PATH, so no repair was tried."'],
        [592, 'note="FALLBACK: tirion is not on PATH, so no repair was tried."'],
        [593, "resumed skipped=2"],
      ),
      night: { ...night, finishedAt: stamp(600) },
      logCheck: { lines: 30, chained: true, intact: true, firstBad: null } as ChainCheck,
    });
    expect(numbers(busy)).toMatchObject({
      Ended: "[[datetime:2026-12-21T21:10:00.000Z]]",
      Duration: "10 min",
      Restarts: "1",
      "Flaky checks": "#3 lint (failed 1 of 3 runs)",
      Log: "intact",
      "Fallbacks in force": "FALLBACK: tirion is not on PATH, so no repair was tried.",
    });
  });

  it("has empty sections for a night with nothing in it", () => {
    const report = hiveOf({ results: [], entries: parseLog(logOf([0, "started queued=0"])), queue: [] }).report;
    expect(report.ready.prs).toEqual([]);
    expect(report.repaired).toEqual([]);
    expect(report.needsYou).toEqual([]);
    expect(report.lessons).toEqual([]);
    expect(report.headline).toMatchObject({ reviewed: 0, ready: 0, needYou: 0 });
  });
});
