import { execFileSync } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { changedFiles } from "../../src/checker/changed-files.js";
import { makeRepo } from "../scout/fixture.js";

it("lists tracked files that were edited, staged or deleted, but not new ones", async () => {
  const repo = await makeRepo({ "a.txt": "1", "é b.txt": "1", "c.txt": "1", "same.txt": "1" });
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, {
      cwd: repo,
      // Keep the developer's own git settings out of the test.
      env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "first");
  expect(await changedFiles(repo)).toEqual([]);

  await writeFile(join(repo, "a.txt"), "changed");
  await writeFile(join(repo, "é b.txt"), "changed");
  git("add", "é b.txt");
  await rm(join(repo, "c.txt"));
  await writeFile(join(repo, "new.txt"), "new");
  expect((await changedFiles(repo)).sort()).toEqual(["a.txt", "c.txt", "é b.txt"]);
});

it("rejects a folder that is not a repository", async () => {
  await expect(changedFiles(join(await makeRepo(), "missing"))).rejects.toThrow();
});
