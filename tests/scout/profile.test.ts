import { describe, expect, it } from "vitest";
import { getProfile } from "../../src/scout/profile.js";
import { makeRepo, manifest } from "./fixture.js";

const files = { "package.json": manifest(["test"]), "package-lock.json": "" };
const detected = {
  install: "npm ci",
  checks: [{ name: "test", command: "npm run test", timeoutSec: 600 }],
  protectedPaths: [".github/", "nightshift.yml", "package-lock.json"],
  source: "detected",
};

describe("getProfile", () => {
  it("returns the detected profile when there is no override", async () => {
    expect(await getProfile(await makeRepo(files))).toEqual(detected);
  });

  it("stays detected when nightshift.yml sets nothing", async () => {
    const repo = await makeRepo({ ...files, "nightshift.yml": "" });
    expect(await getProfile(repo)).toEqual(detected);
  });

  it("replaces only the key that is overridden", async () => {
    const repo = await makeRepo({ ...files, "nightshift.yml": "install: make deps" });
    expect(await getProfile(repo)).toEqual({
      ...detected,
      install: "make deps",
      source: "nightshift.yml",
    });
  });

  it("replaces every key when all are overridden", async () => {
    const repo = await makeRepo({
      ...files,
      "nightshift.yml": `
install: make deps
checks:
  - name: unit
    command: make unit
    timeoutSec: 90
protectedPaths:
  - infra/
`,
    });
    expect(await getProfile(repo)).toEqual({
      install: "make deps",
      checks: [{ name: "unit", command: "make unit", timeoutSec: 90 }],
      protectedPaths: ["infra/", "nightshift.yml"],
      source: "nightshift.yml",
    });
  });

  it("lists nightshift.yml once when the override already protects it", async () => {
    const repo = await makeRepo({
      ...files,
      "nightshift.yml": "protectedPaths: [nightshift.yml, infra/]",
    });
    expect((await getProfile(repo)).protectedPaths).toEqual(["nightshift.yml", "infra/"]);
  });

  it("fails on a malformed nightshift.yml instead of using the detected profile", async () => {
    const repo = await makeRepo({ ...files, "nightshift.yml": "checks: none" });
    await expect(getProfile(repo)).rejects.toThrow("nightshift.yml: checks must be a list");
  });
});
