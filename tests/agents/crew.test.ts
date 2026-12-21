import { describe, expect, it } from "vitest";
import { createCrew } from "../../src/agents/crew.js";
import { answers, check, goodDiagnosis, goodReview, redPr, repairedPr } from "./fixtures.js";

describe("createCrew", () => {
  it("hands a repairable pull request to the Fixer", async () => {
    const { diagnosis, handoff } = await createCrew({ model: answers(goodDiagnosis) }).diagnose(redPr);
    expect(diagnosis).toEqual({ ...goodDiagnosis, usedModel: true });
    expect(handoff).toEqual({
      from: "diagnoser",
      to: "fixer",
      pr: 7,
      reason: "pr-bug: A variable is unused.",
    });
  });

  it("hands what the rules call unrepairable to a human, whatever the model says", async () => {
    const model = answers({ ...goodDiagnosis, cause: "environment" });
    expect((await createCrew({ model }).diagnose(redPr)).handoff.to).toBe("human");
    const broken = { ...redPr, failingOnMain: ["lint"] };
    expect((await createCrew().diagnose(broken)).handoff.to).toBe("human");
  });

  it("hands a vetoed repair to a human, and an approved one to nobody", async () => {
    expect(await createCrew({ model: answers(goodReview) }).review(repairedPr)).toEqual({
      review: { ...goodReview, usedModel: true },
    });
    const red = { ...repairedPr, checksAfter: [check("lint", "fail")] };
    expect((await createCrew().review(red)).handoff).toEqual({
      from: "reviewer",
      to: "human",
      pr: 7,
      reason: "still failing: lint",
    });
  });

  it("gives run_tirion to the Fixer only, also with all agents in one app", async () => {
    const model = answers(goodDiagnosis);
    await createCrew({ model }).diagnose(redPr);
    expect(model.requests[0]?.tools ?? []).toEqual([]);
  });
});
