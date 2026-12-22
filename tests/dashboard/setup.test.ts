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
    expect(statuses(env, ["/usr/bin/gh", "/opt/bin/tirion"])).toEqual({
      gh: "ok", tirion: "ok", model: "ok", key: "ok", sonar: "ok", runs: "ok",
    });
  });

  it("marks what is missing, and a key as unknown while there is no model", () => {
    expect(statuses({ PATH: "/usr/bin" }, [], false)).toEqual({
      gh: "missing", tirion: "missing", model: "missing", key: "unknown", sonar: "missing", runs: "missing",
    });
    expect(statuses({ OMEGA_MODEL: "openai:x" }, []).key).toBe("missing");
  });

  it("treats a blank variable as not set, and finds a program by its Windows names", () => {
    expect(statuses({ SONAR_PROJECT_KEY: "  ", PATH: "/bin" }, ["/bin/gh.exe"])).toMatchObject({
      sonar: "missing",
      gh: "ok",
    });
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
