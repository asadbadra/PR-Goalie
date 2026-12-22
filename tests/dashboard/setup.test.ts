import { describe, expect, it } from "vitest";
import { checkSetup } from "../../src/dashboard/setup.js";

const statuses = (env: Record<string, string | undefined>, files: string[], runsExists = true) =>
  Object.fromEntries(
    checkSetup({ env, fileExists: (path) => files.includes(path), runsExists }).map(({ id, status }) => [id, status]),
  );

describe("checkSetup", () => {
  it("is all ok when everything is there", () => {
    const env = {
      PATH: "/usr/bin:/opt/bin",
      OMEGA_MODEL: "anthropic:x",
      ANTHROPIC_API_KEY: "secret-value",
      SONAR_PROJECT_KEY: "p",
    };
    expect(statuses(env, ["/usr/bin/git", "/usr/bin/gh", "/opt/bin/tirion"])).toEqual({
      git: "ok", gh: "ok", tirion: "ok", model: "ok", key: "ok", sonar: "ok", runs: "ok",
    });
  });

  it("marks what is missing, and a key as unknown while there is no model", () => {
    expect(statuses({ PATH: "/usr/bin" }, [], false)).toEqual({
      git: "missing", gh: "missing", tirion: "missing", model: "missing", key: "unknown", sonar: "missing", runs: "missing",
    });
    expect(statuses({ OMEGA_MODEL: "openai:x" }, []).key).toBe("missing");
  });

  it("treats a blank variable as not set, and finds a program by its Windows names", () => {
    expect(statuses({ SONAR_PROJECT_KEY: "  ", PATH: "/bin" }, ["/bin/gh.exe"])).toMatchObject({
      sonar: "missing",
      gh: "ok",
    });
  });

  it("requires only git, gh, and a key once a model is named, and names the fallbacks", () => {
    const required = (env: Record<string, string>) =>
      checkSetup({ env, fileExists: () => false, runsExists: true }).filter((one) => one.required).map(({ id }) => id);
    expect(required({})).toEqual(["git", "gh"]);
    expect(required({ OMEGA_MODEL: "openai:x" })).toEqual(["git", "gh", "key"]);
    const help = Object.fromEntries(
      checkSetup({ env: {}, fileExists: () => false, runsExists: true }).map(({ id, help }) => [id, help]),
    );
    expect(help.tirion).toContain("no repair is tried, and pull requests that need one are set aside for you");
    expect(help.sonar).toContain("the gate steps are skipped, and no pull request is called ready on gate grounds");
  });

  it("never carries a value", () => {
    const items = checkSetup({
      env: { OMEGA_MODEL: "a:b", OPENAI_API_KEY: "hunter2-hunter2" },
      fileExists: () => false,
      runsExists: true,
    });
    expect(JSON.stringify(items)).not.toContain("hunter2");
  });
});
