import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { errorLineOf, openLessons } from "../../src/agents/lessons.js";
import { createRedactor } from "../../src/tools/redact.js";
import { makeRepo } from "../scout/fixture.js";

async function setup() {
  const file = join(await makeRepo(), "lessons.json");
  const redact = createRedactor({ MY_TOKEN: "hunter2-hunter2" });
  return (night = "2026-12-21") => openLessons({ file, repo: "crew/target", night, redact });
}
const lint = { name: "lint", error: "unused variable x" };
const lesson = (pr: number, text: string, trigger = lint) => ({
  pr,
  key: `${pr}:head:main`,
  triggers: [trigger],
  text,
});

describe("openLessons", () => {
  it("recalls a lesson about the same check after a restart, and no other", async () => {
    const open = await setup();
    await open().store(lesson(3, "Remove it."));
    await open().store(lesson(4, "Fix the sum.", { name: "test", error: "expected" }));

    const book = open("2026-12-22");
    const stored = { pr: 3, text: "lint (unused variable x): Remove it." };
    expect(await book.recall([{ name: "lint", error: "" }])).toEqual([stored]);
    expect(await book.recall([{ name: "build", error: "unused variable x" }])).toEqual([]);
    expect(await book.storedTonight()).toEqual([]);
    expect(await open().storedTonight()).toHaveLength(2);
  });

  it("recalls three at most, the closest first", async () => {
    const book = (await setup())();
    await book.store(lesson(1, "Remove it.", { name: "lint", error: "unused variable" }));
    for (const pr of [2, 3, 4]) await book.store(lesson(pr, "Add it.", { name: "lint", error: "semicolon" }));
    const recalled = await book.recall([lint]);
    expect(recalled).toHaveLength(3);
    expect(recalled[0]?.pr).toBe(1);
  });

  it("stores a lesson once when the step runs again", async () => {
    const open = await setup();
    expect(await open().store(lesson(3, "Remove it."))).toBeDefined();
    expect(await open().store(lesson(3, "Remove it."))).toBeUndefined();
    expect(await open().storedTonight()).toHaveLength(1);
  });

  it("cuts, redacts and cleans a lesson", async () => {
    const book = (await setup())();
    const long = `Set hunter2-hunter2 for @octocat. ${"Again and again. ".repeat(100)}`;
    const stored = await book.store(lesson(3, long));
    expect(stored?.text).toContain("Set *** for octocat.");
    expect(stored?.text.length).toBeLessThanOrEqual(500);
    expect(await book.storedTonight()).toEqual([stored]);
  });
});

describe("errorLineOf", () => {
  it.each([
    ["> app@1.0.0 lint\n> eslint\n\n/home/me/src/a.ts\n  12:5  error  'x' is unused", ": error 'x' is unused"],
    ["start\n\u001b[31mTypeError: bad 7\u001b[0m at src/a.ts:3\n", "TypeError: bad at"],
    ["only this", "only this"],
    ["", ""],
  ])("takes the meaningful line of %j", (output, line) => {
    expect(errorLineOf(output)).toBe(line);
  });
});
