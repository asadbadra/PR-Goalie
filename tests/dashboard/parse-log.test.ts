import { describe, expect, it } from "vitest";
import { completeLines, parseFields, parseLog, parseLogLine } from "../../src/dashboard/parse-log.js";
import { logOf, runningLog } from "./fixture.js";

const at = "2026-12-21T23:14:07+05:30";

describe("parseLogLine", () => {
  it("reads an event with its pull request and step", () => {
    const entry = parseLogLine(`${at} pr=212 step=check result=pass lint=pass test=pass`, 4);
    expect(entry).toMatchObject({
      seq: 4,
      kind: "event",
      pr: 212,
      step: "check",
      fields: { result: "pass", lint: "pass", test: "pass" },
    });
    expect(entry?.ms).toBe(Date.parse("2026-12-21T17:44:07Z"));
  });

  it.each(["started", "resumed", "heartbeat", "finished"] as const)("reads a %s line", (word) => {
    expect(parseLogLine(`${at} ${word} a=1 b=2`)).toMatchObject({ kind: word, fields: { a: "1", b: "2" } });
  });

  it("reads a line with no pull request as a note", () => {
    expect(parseLogLine(`${at} note="main moved"`)).toMatchObject({
      kind: "note",
      fields: { note: "main moved" },
    });
    expect(parseLogLine(`${at} note="main moved"`)?.pr).toBeUndefined();
    expect(parseLogLine(`${at} note=plain`)?.fields.note).toBe("plain");
  });

  it("reads quoted values with spaces, equals signs and escaped quotes", () => {
    const entry = parseLogLine(`${at} pr=1 step=tirion summary="say \\"hi\\" a=b\\nnext" result=failed`);
    expect(entry?.fields).toEqual({
      pr: "1",
      step: "tirion",
      summary: 'say "hi" a=b\nnext',
      result: "failed",
    });
    expect(parseFields('reason="ends with a backslash\\\\" next=1')).toEqual({
      reason: "ends with a backslash\\",
      next: "1",
    });
    expect(parseFields('empty="" other=x')).toEqual({ empty: "", other: "x" });
    expect(parseFields('bad="an \\q escape"')).toBeNull();
  });

  it("reads an event without a pull request", () => {
    expect(parseLogLine(`${at} step=orphan result=x`)).toMatchObject({ kind: "event", pr: undefined });
  });

  it.each([
    ["no timestamp", "pr=1 step=sync"],
    ["a cut timestamp", "2026-12-21T23:1"],
    ["a timestamp alone", at],
    ["an unterminated quote", `${at} pr=1 step=tirion summary="half written`],
    ["an escape that never ends", `${at} pr=1 reason="cut\\`],
    ["a bare word", `${at} pr=1 step`],
    ["a key with a quote", `${at} p"r=1`],
    ["a pull request that is no number", `${at} pr=abc step=sync`],
    ["a date that does not exist", "2026-13-45T25:61:61+00:00 pr=1 step=sync"],
  ])("gives null for %s", (_name, line) => {
    expect(parseLogLine(line)).toBeNull();
  });
});

describe("parseLog", () => {
  it("drops a half written last line, whatever it looks like", () => {
    const whole = logOf([0, "pr=1 step=sync result=merged"]);
    expect(parseLog(`${whole}2026-12-21T21:00:05+00:00 pr=1 step=ch`)).toHaveLength(1);
    expect(completeLines(`${whole}partial`)).toHaveLength(1);
    expect(parseLog(whole)).toHaveLength(1);
  });

  it("skips lines it cannot read, and numbers the rest in order", () => {
    const text = `${logOf([0, "started queued=1"])}garbage\n\n2026-12-21T21:00:05+00:00 pr=1 step=sync\n`;
    expect(parseLog(text).map(({ seq, kind }) => [seq, kind])).toEqual([
      [0, "started"],
      [1, "event"],
    ]);
  });

  it("reads the whole fixture night", () => {
    const entries = parseLog(runningLog());
    expect(entries.length).toBeGreaterThan(30);
    expect(entries.every(({ ms }) => Number.isFinite(ms))).toBe(true);
    expect(parseLog("")).toEqual([]);
  });
});
