import { EventEmitter } from "node:events";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../../src/index.js";
import { defaultWorkdir, parseSettings } from "../../src/night/settings.js";
import { stopOnSignals } from "../../src/night/signals.js";
import { NightState } from "../../src/night/state.js";
import { isAccountProblem } from "../../src/night/tirion-gate.js";
import { createPush, guardGh } from "../../src/tools/guards.js";
import { createRedactor } from "../../src/tools/redact.js";
import { makeRepo } from "../scout/fixture.js";

const REPO = "crew/target";

describe("createPush", () => {
  const good = { repo: REPO, branch: "nightshift/pr-7", sha: "a".repeat(40), checkout: "/c" };

  it("pushes a commit to the crew's branch", async () => {
    const git = vi.fn(async () => "");
    await createPush(REPO, "url", git)(good);
    const refspec = `+${good.sha}:refs/heads/nightshift/pr-7`;
    expect(git).toHaveBeenCalledExactlyOnceWith("/c", ["push", "--quiet", "url", refspec]);
  });

  it.each([
    [{ branch: "main" }, "nightshift/* only"],
    [{ branch: "pr/7" }, "nightshift/* only"],
    [{ branch: "x/nightshift/pr-7" }, "nightshift/* only"],
    [{ branch: "nightshift/pr-7:refs/heads/main" }, "nightshift/* only"],
    [{ repo: "upstream/target" }, "works on crew/target only"],
    [{ sha: "" }, "not a commit"],
  ])("refuses %j before git is called", async (change, message) => {
    const git = vi.fn(async () => "");
    await expect(createPush(REPO, "url", git)({ ...good, ...change })).rejects.toThrow(message);
    expect(git).not.toHaveBeenCalled();
  });
});

describe("guardGh", () => {
  it.each([
    [`pr merge 7 --repo ${REPO}`],
    [`pr close 7 --repo ${REPO}`],
    ["pr list --repo upstream/target"],
    ["pr list"],
    ["api --method POST repos/upstream/target/issues/7/comments --input -"],
    [`api --method PUT repos/${REPO}/pulls/7/merge`],
    [`api --method DELETE repos/${REPO}/git/refs/heads/main`],
    [`api --method DELETE repos/${REPO}/issues/7/labels/bug`],
    [`api repos/${REPO}/issues/7/comments -f body=x`],
    [`api repos/${REPO}/pulls/7/merge -XPUT`],
    [`api --method PATCH repos/${REPO}/pulls/7 --input -`, { state: "closed" }],
    [`api --method PATCH repos/${REPO}/pulls/7 --input -`, { title: "a", base: "other" }],
  ])("refuses gh %s", async (command, input?: object) => {
    const run = vi.fn(async () => "");
    await expect(guardGh(REPO, run)(command.split(" "), JSON.stringify(input))).rejects.toThrow("Refused");
    expect(run).not.toHaveBeenCalled();
  });

  it("lets a new title and body through", async () => {
    const args = `api --method PATCH repos/${REPO}/pulls/7 --input -`.split(" ");
    const input = JSON.stringify({ title: "a", body: "b" });
    const run = vi.fn(async () => "ok");
    expect(await guardGh(REPO, run)(args, input)).toBe("ok");
    expect(run).toHaveBeenCalledWith(args, input);
  });
});

describe("createRedactor", () => {
  const redact = createRedactor({
    GITHUB_TOKEN: "abcdefgh",
    LONG_SECRET: "abcdefgh-ijkl",
    SHORT_KEY: "on",
    SONAR_PROJECT_KEY: "crew_target",
    HOME: "/home/someone",
  });
  it.each([
    ["a abcdefgh b", "a *** b"],
    ["abcdefgh-ijkl", "***"],
    [`ghp_${"a".repeat(36)}`, "***"],
    ["https://me:pass@example.com/x", "https://***@example.com/x"],
    ["on crew_target /home/someone task-force", "on crew_target /home/someone task-force"],
  ])("turns %j into %j", (text, clean) => {
    expect(redact(text)).toBe(clean);
  });
});

describe("isAccountProblem", () => {
  const result = (summary: string, status: "failed" | "succeeded" = "failed") =>
    isAccountProblem({ status, summary, exitCode: 1, durationSec: 1, resultFile: "" });

  it.each(["Usage limit reached.", "You are not signed in.", "Please log in again", "Invalid API key"])(
    "recognises %j",
    (summary) => {
      expect(result(summary)).toBe(true);
      expect(result(summary, "succeeded")).toBe(false);
    },
  );
  it("does not confuse it with a repair about logging in", () => {
    expect(result("The login page test still fails after the sign-in button moved.")).toBe(false);
  });
});

describe("parseSettings", () => {
  const args = ["--repo", REPO, "--workdir", "work"];
  const env = { SONAR_PROJECT_KEY: "key" };

  it("fills in the defaults", () => {
    expect(parseSettings(args, env)).toEqual({
      repo: REPO,
      workdir: resolve("work"),
      hours: 6,
      tirion: "real",
      projectKey: "key",
      limits: { tirionRunsPerHour: 4, tirionRunsPerNight: 20, modelCalls: 1500 },
      checkReruns: 2,
    });
  });

  it("takes the repository from PR_GOALIE_REPO, and has a work folder outside this one", () => {
    expect(parseSettings([], { ...env, PR_GOALIE_REPO: " crew/other " })).toMatchObject({
      repo: "crew/other",
      workdir: defaultWorkdir("crew/other"),
    });
    expect(parseSettings(["--repo", REPO], { ...env, PR_GOALIE_REPO: "crew/other" })).toMatchObject({ repo: REPO });
    expect(defaultWorkdir("crew/target", "/home/me")).toBe(join("/home/me", "pr-goalie-work", "crew-target"));
  });

  it("has no SonarQube project when SONAR_PROJECT_KEY is unset or blank", () => {
    expect(parseSettings(args, {})).toMatchObject({ projectKey: null });
    expect(parseSettings(args, { SONAR_PROJECT_KEY: "  " })).toMatchObject({ projectKey: null });
  });

  it("reads every option and budget", () => {
    const options = ["--hours", "1.5", "--max-prs", "3", "--tirion", "off"];
    expect(parseSettings(args, { ...env, CHECK_RERUNS: "0" })).toMatchObject({ checkReruns: 0 });
    expect(parseSettings([...args, ...options], { ...env, MAX_MODEL_CALLS: "9" })).toMatchObject({
      hours: 1.5,
      maxPrs: 3,
      tirion: "off",
      limits: { modelCalls: 9 },
    });
  });

  it.each([
    [[], env, "--repo is required"],
    [[], { ...env, PR_GOALIE_REPO: "target" }, "not an owner/name"],
    [["--repo", "target", "--workdir", "w"], env, "not an owner/name"],
    [[...args, "--tirion", "maybe"], env, "real, fake or off"],
    [[...args, "--hours", "0"], env, "--hours"],
    [[...args, "--max-prs", "-1"], env, "--max-prs"],
    [args, { ...env, MAX_TIRION_RUNS_PER_HOUR: "many" }, "MAX_TIRION_RUNS_PER_HOUR"],
    [args, { ...env, CHECK_RERUNS: "-1" }, "CHECK_RERUNS"],
    [args, { ...env, CHECK_RERUNS: "10" }, "CHECK_RERUNS"],
  ])("rejects %j with %j", (given, settings, message) => {
    expect(() => parseSettings(given, settings)).toThrow(message);
  });

  it("has the command print the options for --help, and for a mistake", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await main(["--help"])).toBe(0);
    expect(log.mock.calls[0]?.[0]).toContain("--tirion real|fake|off");
    expect(await main([])).toBe(1);
    expect(error.mock.calls[0]?.[0]).toContain("--repo is required");
    vi.restoreAllMocks();
  });
});

describe("NightState", () => {
  const now = Date.parse("2026-12-21T21:00:00Z");
  const HOUR = 3_600_000;

  it("continues a night with time left, and starts a new one after its end", async () => {
    const dir = await makeRepo();
    const file = join(dir, "night.json");
    const load = (at: number) => NightState.load(file, { now: at, hours: 6, runsDir: dir });
    const first = await load(now);
    expect(first.resumed).toBe(false);
    await first.addTirionRun(now);
    await first.setModelCalls(7);

    const again = await load(now + 5 * HOUR);
    expect(again).toMatchObject({ resumed: true, folder: "2026-12-21", modelCalls: 7, tirionRuns: 1 });
    expect(again.deadline).toBe(now + 6 * HOUR);
    expect(again.tirionRunsSince(now + HOUR)).toBe(0);
    expect((await load(now + 6 * HOUR)).resumed).toBe(false);
    await again.finish(now + 5 * HOUR);
    expect(await load(now + 5 * HOUR)).toMatchObject({ resumed: false, modelCalls: 0 });
  });

  it("refuses a file it cannot read", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "night.json"), "{");
    await expect(
      NightState.load(join(dir, "night.json"), { now, hours: 6, runsDir: dir }),
    ).rejects.toThrow("not a valid night");
  });
});

it("finishes the writing once, then exits, when told to stop", async () => {
  const events: string[] = [];
  const host = Object.assign(new EventEmitter(), { exit: (code: number) => events.push(`exit ${code}`) });
  stopOnSignals(async (signal) => {
    await Promise.resolve();
    events.push(`stopped by ${signal}`);
  }, host);
  host.emit("SIGTERM");
  host.emit("SIGINT");
  await vi.waitFor(() => expect(events).toEqual(["stopped by SIGTERM", "exit 143"]));
});
