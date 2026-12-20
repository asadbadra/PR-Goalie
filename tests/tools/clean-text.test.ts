import { describe, expect, it } from "vitest";
import { cleanText } from "../../src/tools/clean-text.js";

describe("cleanText", () => {
  it.each([
    // Mentions
    ["thanks @octo-cat!", "thanks octo-cat!"],
    ["@a and (@b), _@c_, @@d", "a and (b), _c_, d"],
    ["cc @org/team", "cc org/team"],
    // References
    ["see #123.", "see no. 123."],
    ["(#1, #2)", "(no. 1, no. 2)"],
    ["see owner/repo#123", "see owner/repo no. 123"],
    ["see my-org/my.repo-#4", "see my-org/my.repo- no. 4"],
    ["see GH-12", "see no. 12"],
    // Closing keywords
    ["Fixes #12", "no. 12"],
    ["closes: #1, resolved owner/repo#2", "no. 1, owner/repo no. 2"],
    ["FIXED GH-3", "no. 3"],
    ["Resolves https://github.com/o/r/issues/5", "o/r/issues/5"],
    ["fix [#5](https://github.com/o/r/issues/5)", "no. 5"],
    // Links
    ["[the docs](https://github.com/o/r/blob/main/a.md)", "the docs"],
    ['[the docs](http://www.github.com/o/r "title")', "the docs"],
    ["[![build](https://github.com/o/r/b.svg)](https://github.com/o/r/actions)", "build"],
    ["[https://github.com/o/r/pull/1](https://github.com/o/r/pull/1)", "o/r/pull/1"],
    ["at https://github.com/o/r/pull/9#issuecomment-1 and", "at o/r/pull/9#issuecomment-1 and"],
    ["at <https://github.com/o/r/pull/9>", "at o/r/pull/9"],
    ["at github.com/o/r and HTTPS://GitHub.com/o/r", "at o/r and o/r"],
  ])("cleans %j", (text, cleaned) => {
    expect(cleanText(text)).toBe(cleaned);
  });

  it.each([
    "Add a retry to the parser\n\n- fixes the crash\n- closes the file",
    "mail me@example.com about C# 12 and &#39;quotes&#39;",
    "[docs](https://example.com/a) and https://gist.github.com/a/b",
    "prefix # heading, colour #12ab34",
    "",
  ])("leaves %j alone", (text) => {
    expect(cleanText(text)).toBe(text);
  });

  it("gives the same text when applied twice", () => {
    const once = cleanText("Fixes owner/repo#1 by @a, see https://github.com/o/r/issues/2");
    expect(cleanText(once)).toBe(once);
  });

  it("stays fast on long hostile text", () => {
    const started = performance.now();
    const link = "https://github.com/";
    for (const part of ["[", `[](${link}`, "a/", "a-.", "fixes ", "@", `<${link}`]) {
      cleanText(part.repeat(65_536 / part.length));
    }
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
