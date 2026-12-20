import { describe, expect, it } from "vitest";
import { loadOverride, OverrideError } from "../../src/scout/override.js";
import { makeRepo } from "./fixture.js";

describe("loadOverride", () => {
  it("returns null when there is no nightshift.yml", async () => {
    expect(await loadOverride(await makeRepo())).toBeNull();
  });

  it("sets nothing for a file holding only comments", async () => {
    const repo = await makeRepo({ "nightshift.yml": "# install: npm ci\n" });
    expect(await loadOverride(repo)).toEqual({});
  });

  it("fills in the default timeout when a check leaves it out", async () => {
    const repo = await makeRepo({
      "nightshift.yml": `
checks:
  - { name: test, command: make test }
  - { name: docs, command: make docs }
  - { name: slow, command: make slow, timeoutSec: 1200 }
`,
    });
    expect(await loadOverride(repo)).toEqual({
      checks: [
        { name: "test", command: "make test", timeoutSec: 600 },
        { name: "docs", command: "make docs", timeoutSec: 300 },
        { name: "slow", command: "make slow", timeoutSec: 1200 },
      ],
    });
  });

  it.each([
    ["install: 5", "install"],
    ["install:", "install"],
    ["checks: npm test", "checks"],
    ["checks: [npm test]", "checks[0]"],
    ["checks: [{ command: a }]", "checks[0].name"],
    ["checks: [{ name: a, command: a }, { name: b }]", "checks[1].command"],
    ["checks: [{ name: a, command: a, timeoutSec: soon }]", "checks[0].timeoutSec"],
    ["checks: [{ name: a, command: a, timeoutSec: 0 }]", "checks[0].timeoutSec"],
    ["checks: [{ name: a, command: a, timeoutSec: .inf }]", "checks[0].timeoutSec"],
    ["checks: [{ name: a, command: a, timeout: 5 }]", "checks[0].timeout"],
    ["protectedPaths: src/", "protectedPaths"],
    ["protectedPaths: [src/, 5]", "protectedPaths[1]"],
    ["instal: npm ci", "instal"],
  ])("names the bad field in `%s`", async (contents, field) => {
    const repo = await makeRepo({ "nightshift.yml": contents });
    const error: unknown = await loadOverride(repo).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(OverrideError);
    expect((error as OverrideError).field).toBe(field);
    expect((error as OverrideError).message).toContain(`nightshift.yml: ${field} `);
  });

  it.each([
    ["checks: [", /nightshift\.yml: is not valid YAML/],
    ["- npm ci", /nightshift\.yml: must be a mapping/],
  ])("rejects the whole file for `%s`", async (contents, message) => {
    const repo = await makeRepo({ "nightshift.yml": contents });
    await expect(loadOverride(repo)).rejects.toThrow(message);
  });
});
