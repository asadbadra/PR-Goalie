import { describe, expect, it } from "vitest";
import { createCrew } from "../../src/agents/crew.js";
import { answers, check, goodDiagnosis, goodReview, handsTo, redPr, repairedPr } from "./fixtures.js";

const finding = { cause: "pr-bug", summary: "A variable is unused.", advice: "Look at src/a.ts." };
const opinion = { concerns: ["It hides the bug."], explanation: "The rule was avoided." };

describe("the Diagnoser's handoff", () => {
  it.each([
    ["Omega's handoff tool", handsTo("fixer", finding)],
    ["a plain answer", goodDiagnosis],
  ])("takes a repairable pull request to the Fixer, through %s", async (_name, turn) => {
    const { diagnosis, handoff } = await createCrew({ model: answers(turn) }).diagnose(redPr);
    expect(diagnosis).toMatchObject({ ...goodDiagnosis, usedModel: true });
    expect(handoff).toEqual({
      from: "diagnoser",
      to: "fixer",
      pr: 7,
      reason: "pr-bug: A variable is unused.",
    });
  });

  it("takes it to a human when the model says so", async () => {
    const model = answers(handsTo("human", finding));
    const { diagnosis, handoff } = await createCrew({ model }).diagnose(redPr);
    expect(diagnosis).toMatchObject({ repairable: false, advice: "" });
    expect(handoff.to).toBe("human");
    expect(handoff.overruled).toBeUndefined();
  });

  it.each(["environment", "main-broken"])(
    "is overruled when the model wants %s repaired",
    async (cause) => {
      const model = answers(handsTo("fixer", { ...finding, cause }));
      expect((await createCrew({ model }).diagnose(redPr)).handoff).toMatchObject({
        to: "human",
        overruled: `asked for the fixer, but ${cause} is never repaired`,
      });
    },
  );

  it("goes to a human without asking the model when main fails too", async () => {
    const model = answers(handsTo("fixer", finding));
    const broken = { ...redPr, failingOnMain: ["lint"] };
    expect((await createCrew({ model }).diagnose(broken)).handoff.to).toBe("human");
    expect(model.calls).toBe(0);
  });

  it("must have a payload that fits, and gets another turn to put it right", async () => {
    const model = answers(handsTo("fixer", { cause: "gremlins" }), handsTo("fixer", finding));
    expect((await createCrew({ model }).diagnose(redPr)).diagnosis).toMatchObject(goodDiagnosis);
    expect(model.calls).toBe(2);
  });

  it("cannot go to an agent that is not on the route", async () => {
    const model = answers(handsTo("reporter", finding), handsTo("human", finding));
    expect((await createCrew({ model }).diagnose(redPr)).handoff.to).toBe("human");
    expect(model.calls).toBe(2);
  });
});

describe("the Reviewer's handoff", () => {
  it("is not made for a repair it approves", async () => {
    expect(await createCrew({ model: answers(goodReview) }).review(repairedPr)).toEqual({
      review: { ...goodReview, usedModel: true },
    });
  });

  it.each(["fixer", "human"])("can take the repair to the %s", async (to) => {
    const { review, handoff } = await createCrew({ model: answers(handsTo(to, opinion)) }).review(
      repairedPr,
    );
    expect(review).toEqual({ ...opinion, approve: false, requested: to, usedModel: true });
    expect(handoff).toEqual({ from: "reviewer", to, pr: 7, reason: "It hides the bug." });
  });

  it("is overruled when the repair cannot go back", async () => {
    const model = answers(handsTo("fixer", opinion));
    const input = { ...repairedPr, sendBackObstacle: "repair budget used" };
    expect((await createCrew({ model }).review(input)).handoff).toMatchObject({
      to: "human",
      overruled: "asked for the fixer, but repair budget used",
    });
  });

  it("goes to a human for a repair whose checks fail, without asking the model", async () => {
    const model = answers(goodReview);
    const red = { ...repairedPr, checksAfter: [check("lint", "fail")] };
    expect((await createCrew({ model }).review(red)).handoff).toEqual({
      from: "reviewer",
      to: "human",
      pr: 7,
      reason: "still failing: lint",
    });
    expect(model.calls).toBe(0);
  });
});

it("gives the Diagnoser tools that only look, and keeps run_tirion from every model", async () => {
  const namesFor = async (work: (crew: ReturnType<typeof createCrew>) => Promise<unknown>) => {
    const model = answers("no", "no");
    await work(createCrew({ model }));
    return (model.requests[0]?.tools ?? []).map(({ name }) => name).sort();
  };
  expect(await namesFor((crew) => crew.diagnose(redPr))).toEqual([
    "list_files", "omega_handoff", "read_file", "recall_lessons", "rerun_check", "search_code", "show_diff",
  ]);
  expect(await namesFor((crew) => crew.review(repairedPr))).toEqual(["omega_handoff"]);
});
