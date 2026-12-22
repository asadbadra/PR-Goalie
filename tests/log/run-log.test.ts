import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAIN_START, chainOf, checkChain, describeChain } from "../../src/log/chain.js";
import { openRunLog, traceFilePath } from "../../src/log/run-log.js";
import { verifyLog } from "../../src/log/verify-log.js";
import { makeRepo } from "../scout/fixture.js";

const DATE = "2026-12-21";
const STAMP = "2026-12-21T23:14:07+05:30";

beforeEach(() => {
  vi.stubEnv("TZ", "Asia/Kolkata");
  vi.useFakeTimers({ now: new Date("2026-12-21T17:44:07Z") });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** The log as these tests compare it: the chain has tests of its own. */
const withoutChains = (text: string) => text.replace(/ chain=[0-9a-f]{12}$/gm, "");

describe("the chain", () => {
  it("ends every line, continues after a restart and over a cut line, and is checked by verify-log", async () => {
    const { dir, log } = await openTemporary();
    log.started({ queued: 2 });
    log.note("one");
    appendFileSync(log.path, "2026-12-21T23:1");
    openRunLog(DATE, dir).note("two");
    const text = readFileSync(log.path, "utf8");
    const lines = text.trim().split("\n");
    expect(lines.filter((line) => / chain=[0-9a-f]{12}$/.test(line))).toHaveLength(3);
    expect(lines[0]).toBe(`${STAMP} started queued=2 chain=${chainOf(CHAIN_START, `${STAMP} started queued=2`)}`);
    expect(checkChain(text)).toMatchObject({ intact: true, lines: 4, cut: 1, firstBad: null });

    const printed: string[] = [];
    expect(verifyLog([join(dir, DATE)], (line) => printed.push(line))).toBe(0);
    writeFileSync(log.path, text.replace("note=one", "note=One"));
    expect(verifyLog([join(dir, DATE)], (line) => printed.push(line))).toBe(1);
    // The cut line is folded into the chain, so changing it breaks the line after it.
    writeFileSync(log.path, text.replace("2026-12-21T23:1\n", "2026-12-21T23:2\n"));
    expect(verifyLog([join(dir, DATE)], (line) => printed.push(line))).toBe(1);
    expect(printed).toEqual([
      "intact, 4 lines (1 cut short by a restart)",
      "changed: line 2 does not match its chain",
      "changed: line 4 does not match its chain",
    ]);
  });

  it("tells a log from before chains, an empty one and a missing one", async () => {
    const dir = await makeRepo();
    mkdirSync(join(dir, DATE));
    const printed: string[] = [];
    const verify = () => verifyLog([join(dir, DATE)], (line) => printed.push(line));
    expect(verify()).toBe(1);
    writeFileSync(join(dir, DATE, "night-shift.log"), "");
    expect(verify()).toBe(1);
    writeFileSync(join(dir, DATE, "night-shift.log"), `${STAMP} started queued=1\n`);
    expect(verify()).toBe(1);
    expect(verifyLog([], (line) => printed.push(line))).toBe(1);
    expect(verifyLog(["--help"], (line) => printed.push(line))).toBe(0);
    expect(printed.slice(0, 3)).toEqual([
      `There is no night-shift.log in ${join(dir, DATE)}.`,
      "empty: no lines yet",
      "not chained: 1 lines written before logs were chained",
    ]);
    expect(printed[3]).toMatch(/^Usage: npm run verify-log/);
    expect(describeChain({ intact: false, lines: 1, cut: 1, firstBad: null, chained: true, last: "" })).toBe("changed");
  });
});

async function openTemporary() {
  const dir = await makeRepo();
  const log = openRunLog(DATE, dir);
  return { dir, log, text: () => withoutChains(readFileSync(log.path, "utf8")) };
}

describe("openRunLog", () => {
  it("writes each kind of line, on disk right after the call", async () => {
    const { dir, log, text } = await openTemporary();
    expect(log.path).toBe(join(dir, DATE, "night-shift.log"));

    let expected = "";
    const expectNext = (line: string) => {
      expected += `${STAMP} ${line}\n`;
      expect(text()).toBe(expected);
    };

    log.started({ queued: 106 });
    expectNext("started queued=106");
    log.event({ pr: 212, step: "check", result: "pass", lint: "pass", test: "pass" });
    expectNext("pr=212 step=check result=pass lint=pass test=pass");
    log.note("main moved");
    expectNext('note="main moved"');
    log.resumed({ skipped: 23, resuming: { pr: 144, step: "check" } });
    expectNext("resumed skipped=23 resuming_pr=144 resuming_step=check");
    log.resumed({ skipped: 23 });
    expectNext("resumed skipped=23");
    log.finished({ ready: 80, failed: 1 });
    expectNext("finished ready=80 failed=1");
  });

  it.each([
    ["America/St_Johns", "2026-12-21T14:14:07-03:30"],
    ["UTC", "2026-12-21T17:44:07+00:00"],
  ])("stamps lines with the local offset in %s", async (zone, stamp) => {
    vi.stubEnv("TZ", zone);
    const { log, text } = await openTemporary();
    log.started({ queued: 1 });
    expect(text()).toBe(`${stamp} started queued=1\n`);
  });

  it("stamps lines in UTC when asked to, whatever the local zone", async () => {
    const log = openRunLog(DATE, await makeRepo(), { utc: true });
    log.started({ queued: 1 });
    expect(withoutChains(readFileSync(log.path, "utf8"))).toBe("2026-12-21T17:44:07+00:00 started queued=1\n");
  });

  it.each([
    ["two words", '"two words"'],
    ["a\r\nb\nc", '"a b c"'],
    ["a\u2028b", '"a b"'],
    ['say "hi"', String.raw`"say \"hi\""`],
    ["a=b", '"a=b"'],
    ["", '""'],
    ["plain", "plain"],
  ])("formats the value %j as %s", async (value, formatted) => {
    const { log, text } = await openTemporary();
    log.event({ pr: 1, reason: value });
    expect(text()).toBe(`${STAMP} pr=1 reason=${formatted}\n`);
  });

  it("keeps a field name with spaces or line breaks in one piece", async () => {
    const { log, text } = await openTemporary();
    log.event({ pr: 1, "unit\ntests": "pass" });
    expect(text()).toBe(`${STAMP} pr=1 unit_tests=pass\n`);
  });

  it("masks fields named like secrets", async () => {
    const { log, text } = await openTemporary();
    log.event({ pr: 1, GITHUB_TOKEN: "a1", clientSecret: "b2", apiKey: "c3", password: "d4" });
    expect(text()).toBe(
      `${STAMP} pr=1 GITHUB_TOKEN=*** clientSecret=*** apiKey=*** password=***\n`,
    );
  });

  it("continues an existing file, ending a line that a kill cut short", async () => {
    const { dir, log, text } = await openTemporary();
    log.started({ queued: 2 });
    openRunLog(DATE, dir).note("second");
    appendFileSync(log.path, "2026-12-21T23:1");
    openRunLog(DATE, dir).note("third");

    expect(text().split("\n")).toEqual([
      `${STAMP} started queued=2`,
      `${STAMP} note=second`,
      "2026-12-21T23:1",
      `${STAMP} note=third`,
      "",
    ]);
  });
});

describe("startHeartbeat", () => {
  it("logs current counts every 5 minutes until stopped", async () => {
    const { log, text } = await openTemporary();
    const counts = { done: 12, pending: 70, failed: 1 };
    const stop = log.startHeartbeat(() => counts);

    vi.advanceTimersByTime(5 * 60 * 1000 - 1);
    expect(text()).toBe("");
    vi.advanceTimersByTime(1);
    counts.done = 13;
    vi.advanceTimersByTime(5 * 60 * 1000);
    stop();
    vi.advanceTimersByTime(60 * 60 * 1000);

    expect(text()).toBe(
      "2026-12-21T23:19:07+05:30 heartbeat done=12 pending=70 failed=1\n" +
        "2026-12-21T23:24:07+05:30 heartbeat done=13 pending=70 failed=1\n",
    );
  });

  it("takes another interval and does not keep the process alive", async () => {
    const { log, text } = await openTemporary();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const stop = log.startHeartbeat(() => ({ done: 1 }), 1000);
    const timer = setIntervalSpy.mock.results[0]?.value as NodeJS.Timeout;

    expect(timer.hasRef()).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(text()).toContain("heartbeat done=1\n");
    stop();
    setIntervalSpy.mockRestore();
  });
});

it("puts Omega's trace file beside the log", () => {
  expect(traceFilePath(DATE)).toBe(join("runs", DATE, "trace.json"));
});
