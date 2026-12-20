import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSavedProfile, saveProfile } from "../../src/scout/store.js";
import type { RepoProfile } from "../../src/types.js";
import { makeRepo } from "./fixture.js";

const profile: RepoProfile = {
  install: "npm ci",
  checks: [{ name: "test", command: "npm run test", timeoutSec: 600 }],
  protectedPaths: [".github/"],
  source: "detected",
};

describe("saved profiles", () => {
  it("loads back the profile that was saved, creating the folder", async () => {
    const dir = join(await makeRepo(), "state", "profiles");
    await saveProfile("owner/name", profile, dir);

    expect(await loadSavedProfile("owner/name", dir)).toEqual(profile);
    expect(await readdir(dir)).toEqual(["owner%2Fname.json"]);
  });

  it("returns null when nothing was saved", async () => {
    expect(await loadSavedProfile("owner/name", await makeRepo())).toBeNull();
  });

  it("replaces the earlier profile, even after a crash left a partial temporary file", async () => {
    const dir = await makeRepo();
    await saveProfile("owner/name", profile, dir);
    await writeFile(join(dir, "owner%2Fname.json.tmp"), '{ "install": ');
    expect(await loadSavedProfile("owner/name", dir)).toEqual(profile);

    const updated = { ...profile, install: "make deps" };
    await saveProfile("owner/name", updated, dir);
    expect(await loadSavedProfile("owner/name", dir)).toEqual(updated);
    expect(await readdir(dir)).toEqual(["owner%2Fname.json"]);
  });
});
