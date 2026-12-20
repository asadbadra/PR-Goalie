import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectProfile } from "../../src/scout/detect.js";
import { makeRepo, manifest } from "./fixture.js";

describe("detectProfile", () => {
  it.each([
    ["package-lock.json", "npm ci", "npm run test"],
    ["npm-shrinkwrap.json", "npm ci", "npm run test"],
    ["pnpm-lock.yaml", "pnpm install --frozen-lockfile", "pnpm run test"],
    ["yarn.lock", "yarn install --frozen-lockfile", "yarn run test"],
  ])("uses the package manager that owns %s", async (lockfile, install, command) => {
    const repo = await makeRepo({ "package.json": manifest(["test"]), [lockfile]: "" });

    expect(await detectProfile(repo)).toEqual({
      install,
      checks: [{ name: "test", command, timeoutSec: 600 }],
      protectedPaths: [".github/", "nightshift.yml", lockfile],
      source: "detected",
    });
  });

  it("falls back to npm install without a lockfile", async () => {
    const repo = await makeRepo({ "package.json": manifest([]) });
    expect((await detectProfile(repo)).install).toBe("npm install");
  });

  it("prefers the packageManager field over the lockfile", async () => {
    const repo = await makeRepo({
      "package.json": manifest(["lint"], { packageManager: "pnpm@9.1.0" }),
      "package-lock.json": "",
    });
    const profile = await detectProfile(repo);

    // pnpm has no lockfile here, so a frozen install could not work.
    expect(profile.install).toBe("pnpm install");
    expect(profile.checks[0]?.command).toBe("pnpm run lint");
  });

  it("uses the lockfile when the packageManager field names an unsupported tool", async () => {
    const repo = await makeRepo({
      "package.json": manifest([], { packageManager: "bun@1.2.0" }),
      "yarn.lock": "",
    });
    expect((await detectProfile(repo)).install).toBe("yarn install --frozen-lockfile");
  });

  it.each([
    ["yarn@4.1.0", "yarn install --immutable"],
    ["yarn@2.0.0+sha224.abc123", "yarn install --immutable"],
    ["yarn@10.0.0", "yarn install --immutable"],
    ["yarn@1.22.22", "yarn install --frozen-lockfile"],
    ["yarn", "yarn install --frozen-lockfile"],
  ])("installs %s with `%s`", async (packageManager, install) => {
    const repo = await makeRepo({
      "package.json": manifest([], { packageManager }),
      "yarn.lock": "",
    });
    expect((await detectProfile(repo)).install).toBe(install);
  });

  it("keeps only lint, test and build, in that order", async () => {
    const repo = await makeRepo({
      "package.json": manifest(["test", "lint", "build", "start", "deploy"]),
    });
    expect((await detectProfile(repo)).checks).toEqual([
      { name: "lint", command: "npm run lint", timeoutSec: 300 },
      { name: "test", command: "npm run test", timeoutSec: 600 },
      { name: "build", command: "npm run build", timeoutSec: 300 },
    ]);
  });

  it.each(["typecheck", "type-check"])("runs %s between lint and test", async (script) => {
    const repo = await makeRepo({ "package.json": manifest(["test", script, "lint"]) });
    const names = (await detectProfile(repo)).checks.map((check) => check.name);
    expect(names).toEqual(["lint", script, "test"]);
  });

  it("leaves out scripts that watch, serve, deploy, publish or release", async () => {
    const repo = await makeRepo({
      "package.json": manifest(["test:watch", "serve", "build:deploy", "publish", "release"]),
    });
    expect((await detectProfile(repo)).checks).toEqual([]);
  });

  it("protects root lint, type-check and test configuration but not other files", async () => {
    const configs = [
      ".eslintrc.json",
      ".mocharc.yml",
      "eslint.config.js",
      "jest.config.ts",
      "tsconfig.build.json",
      "tsconfig.json",
      "vitest.config.ts",
    ];
    const files = [...configs, "README.md", "index.ts", "package.json"];
    const repo = await makeRepo(Object.fromEntries(files.map((name) => [name, "{}"])));
    expect((await detectProfile(repo)).protectedPaths).toEqual([
      ".github/",
      "nightshift.yml",
      ...configs,
    ]);
  });

  it("gives a repository with no package.json nothing to install and no checks", async () => {
    expect(await detectProfile(await makeRepo())).toEqual({
      install: "",
      checks: [],
      protectedPaths: [".github/", "nightshift.yml"],
      source: "detected",
    });
  });

  it.each([
    ["{ oops", /package\.json is not valid JSON/],
    ["[]", /package\.json must contain a JSON object/],
  ])("rejects the unusable package.json %s", async (contents, message) => {
    const repo = await makeRepo({ "package.json": contents });
    await expect(detectProfile(repo)).rejects.toThrow(message);
  });

  it("fails when the repository path does not exist", async () => {
    const missing = join(await makeRepo(), "missing");
    await expect(detectProfile(missing)).rejects.toThrow("ENOENT");
  });
});
