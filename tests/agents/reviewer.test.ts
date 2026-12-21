import { describe, expect, it } from "vitest";
import { review } from "../../src/agents/reviewer.js";
import { answers, check, goodReview, repairedPr } from "./fixtures.js";

const plainExplanation =
  "The crew changed 1 file(s), adding 0 and removing 1 line(s). Now passing: lint, test.";

describe("review", () => {
  it("returns the model's approval", async () => {
    const model = answers(goodReview);
    expect(await review(repairedPr, model)).toEqual({ ...goodReview, usedModel: true });
    expect(JSON.stringify(model.requests[0]?.messages)).toContain("-const x = 1;");
  });

  it("can veto a repair, always with a concern", async () => {
    const veto = { ...goodReview, approve: false };
    expect(await review(repairedPr, answers({ ...veto, concerns: ["It hides the bug."] }))).toEqual({
      ...veto,
      concerns: ["It hides the bug."],
      requested: "human",
      usedModel: true,
    });
    expect((await review(repairedPr, answers(veto))).concerns).toEqual([
      "the Reviewer gave no reason",
    ]);
  });

  it.each([
    ["still fails", [check("lint", "pass"), check("test", "timeout")], "still failing: test"],
    ["was never checked", [], "no checks were run after the repair"],
  ])("never approves a repair that %s, whatever the model would say", async (_name, after, concern) => {
    const model = answers(goodReview);
    expect(await review({ ...repairedPr, checksAfter: after }, model)).toMatchObject({
      approve: false,
      concerns: [concern],
      usedModel: false,
    });
    expect(model.calls).toBe(0);
  });

  it.each([
    ["there is no model", undefined],
    ["the model throws", answers(new Error("HTTP 500"))],
    ["the answer is not JSON", answers("fine", "fine")],
    ["a field is missing", answers({ approve: false }, { approve: false })],
  ])("approves with a concern when %s", async (_name, model) => {
    expect(await review(repairedPr, model)).toEqual({
      approve: true,
      concerns: ["not reviewed by the model"],
      explanation: plainExplanation,
      usedModel: false,
    });
  });

  it("cuts a long explanation and a long list of concerns", async () => {
    const long = {
      approve: true,
      concerns: Array.from({ length: 9 }, (_, index) => `Concern ${index}.`),
      explanation: "One. Two. Three. Four. Five.",
    };
    const result = await review(repairedPr, answers(long));
    expect(result.explanation).toBe("One. Two. Three. Four.");
    expect(result.concerns).toHaveLength(5);
  });
});
