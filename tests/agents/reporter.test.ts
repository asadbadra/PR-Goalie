import { describe, expect, it } from "vitest";
import { type ReportInput, writeReport } from "../../src/agents/reporter.js";
import type { PrResult } from "../../src/types.js";
import { answers } from "./fixtures.js";

const result = (pr: number, verdict: PrResult["verdict"], reason = "fine"): PrResult => ({
  pr,
  verdict,
  reason,
  checks: [],
  startedAt: "2026-12-21T22:00:00Z",
  finishedAt: "2026-12-21T22:12:00Z",
});

const night: ReportInput = {
  date: "2026-12-21",
  results: [
    result(1, "ready"),
    result(2, "ready"),
    {
      ...result(3, "repaired", "lint fixed"),
      handoffs: [
        { from: "diagnoser", to: "fixer", pr: 3, reason: "a" },
        { from: "reviewer", to: "fixer", pr: 3, reason: "b" },
      ],
      lessonsUsed: 2,
    },
    {
      ...result(4, "needs-human", "failing: a|b\n# <b>Fake</b>"),
      handoffs: [{ from: "diagnoser", to: "human", pr: 4, reason: "c" }],
    },
    result(5, "outdated"),
  ],
  counts: { pending: 2, in_progress: 1, done: 5, failed: 1 },
  startedAt: "2026-12-21T21:00:00Z",
  finishedAt: "2026-12-22T03:05:00Z",
  budgets: [{ name: "Model calls", used: 12, limit: 400 }],
  lessons: [{ pr: 3, text: "lint: remove <x>." }],
};

const body = [
  "## Verdicts",
  "",
  "| Verdict | Count | Pull requests |",
  "| --- | --- | --- |",
  "| ready | 2 | #1, #2 |",
  "| repaired | 1 | #3 |",
  "| needs-human | 1 | #4 |",
  "| outdated | 1 | #5 |",
  "| total | 5 |  |",
  "",
  "## Needs a human",
  "",
  "| Pull request | Why | Time |",
  "| --- | --- | --- |",
  String.raw`| #4 | failing: a\|b \# \<b\>Fake\</b\> | 12 min |`,
  "",
  "## Repairs made",
  "",
  "| Pull request | Why | Time |",
  "| --- | --- | --- |",
  "| #3 | lint fixed | 12 min |",
  "",
  "## Handoffs",
  "",
  "- Nurse · Diagnoser to Builder · Fixer (Tirion): 1 (#3)",
  "- Guard · Reviewer back to Builder · Fixer (Tirion): 1 (#3)",
  "- Set aside for you: 1 (#4)",
  "",
  "## What the crew learned",
  "",
  String.raw`- From #3: lint: remove \<x\>.`,
  "- Earlier lessons used: 2",
  "",
  "## The night",
  "",
  "- Time taken: 6 h 5 min (2026-12-21T21:00:00Z to 2026-12-22T03:05:00Z)",
  "- Queue: 5 done, 1 could not be processed, 3 not finished",
  "- Model calls: 12 of 400 used",
  "",
].join("\n");
const title = "# PR Goalie report, night of 2026-12-21\n\n";

describe("writeReport", () => {
  it("builds every number itself and opens with the model's summary", async () => {
    const report = await writeReport(night, answers({ summary: "A calm night. One needs you." }));
    expect(report).toEqual({
      markdown: `${title}A calm night. One needs you.\n\n${body}`,
      usedModel: true,
    });
  });

  it.each([
    ["there is no model", undefined],
    ["the model throws", answers(new Error("HTTP 500"))],
    ["the answer is not JSON", answers("calm", "calm")],
    ["every sentence has a number", answers({ summary: "All 99 are ready." })],
  ])("leaves the summary out when %s", async (_name, model) => {
    expect(await writeReport(night, model)).toEqual({ markdown: title + body, usedModel: false });
  });

  it("keeps five sentences at most, without the model's own numbers or markup", async () => {
    const summary = "# One.\nTwo. All 99 are ready. Three. Four. Five. Six.";
    const { markdown } = await writeReport(night, answers({ summary }));
    expect(markdown).toBe(`${title}\\# One. Two. Three. Four. Five.\n\n${body}`);
  });

  it("says so when nothing needed a human or a repair", async () => {
    const { markdown } = await writeReport(
      { ...night, results: [], lessons: [], modelNotice: "No model." },
      undefined,
    );
    expect(markdown.startsWith(`${title}**No model.**\n\n`)).toBe(true);
    expect(markdown).toContain("- Nothing new.");
    expect(markdown).toContain("- Set aside for you: 0\n");
    expect(markdown).toContain("## Needs a human\n\nNone.");
    expect(markdown).toContain("## Repairs made\n\nNone.");
    expect(markdown).toContain("| total | 0 |");
  });
});
