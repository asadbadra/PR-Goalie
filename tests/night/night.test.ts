import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { functionModel, type ScriptedReply, withCallBudget } from "@future-agi/omega-core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NO_SONAR_NOTICE, NO_TIRION_NOTICE, type NightDeps, openNight } from "../../src/night/night.js";
import type { Settings } from "../../src/night/settings.js";
import type { SonarClient } from "../../src/tools/sonar.js";
import type { TirionResult } from "../../src/tools/tirion.js";
import type { PrResult } from "../../src/types.js";
import { calls, handsTo } from "../agents/fixtures.js";
import { FakeTarget, REPO } from "./fake-target.js";

vi.setConfig({ testTimeout: 60_000 });

const MINUTE = 60_000;
const CHECKS = `
checks:
  - { name: lint, command: "! grep -rE 'BAD|WORSE' src" }
  - { name: docs, command: "test -f docs.md" }
`;

beforeEach(() => {
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  return () => vi.unstubAllEnvs();
});

const tirionResult = (status: TirionResult["status"], summary: string): TirionResult => ({
  status,
  summary,
  exitCode: status === "succeeded" ? 0 : 1,
  durationSec: 1,
  resultFile: "none",
});

/** Gives an agent's next turn. `turn` counts from 1 within one run of the agent. */
type Respond = (agent: "Diagnose" | "Review" | "Write", pr: number, prompt: string, turn: number) => object;

/** A model for the whole crew. It knows the agent and the pull request by the prompt. */
const crewModel =
  (respond: Respond): NonNullable<NightDeps["getModel"]> =>
  ({ maxModelCalls } = {}) =>
    withCallBudget(
      functionModel({
        respond: ({ messages }): ScriptedReply | string => {
          const prompt = String(messages.find(({ role }) => role === "user")?.content);
          const agent = prompt.split(" ")[0] as Parameters<Respond>[0];
          const pr = Number(/pull request (\d+)/.exec(prompt)?.[1]);
          const turn = messages.filter(({ role }) => role === "assistant").length + 1;
          const reply = respond(agent, pr, prompt, turn);
          return "toolCalls" in reply ? (reply as ScriptedReply) : JSON.stringify(reply);
        },
      }),
      { maxCalls: maxModelCalls },
    );

const FINDING = { cause: "pr-bug", summary: "Bad text.", advice: "Look at it." };
const APPROVAL = { approve: true, concerns: [], explanation: "The bad word was replaced." };
const OBJECTION = { concerns: ["It hides the bug."], explanation: "The text was changed." };
const SUMMARY = { summary: "A short night." };

/** A target repository, and everything a night needs to run on it with a clock that only sleep moves. */
function setup(mainFiles: Record<string, string> = { "docs.md": "docs\n" }) {
  const target = new FakeTarget({ "nightshift.yml": CHECKS, "src/main.txt": "ok\n", ...mainFiles });
  const clock = { now: Date.parse("2026-12-21T21:00:00Z") };
  /** Runs in place of each wait of the watch, in turn. */
  const duringSleep: (() => void)[] = [];
  const tirionTasks: string[] = [];

  const sonar: SonarClient = {
    waitForAnalysis: async () => ({ status: "analysed", analysisDate: "today" }),
    getGate: async () => ({ status: "passed", failedConditions: [] }),
    getIssues: async () => [],
    getHotspots: async () => [],
  };
  const deps = {
    env: { SECRET_TOKEN: "hunter2-hunter2" } as Record<string, string | undefined>,
    gh: target.gh,
    sonar,
    // Repairs what is BAD, and cannot do anything about what is WORSE.
    runTirion: async (task: string, checkout: string) => {
      tirionTasks.push(task);
      const file = /src\/\S+\.txt/.exec(task)?.[0] ?? "";
      const text = readFileSync(join(checkout, file), "utf8");
      if (!text.includes("BAD")) return tirionResult("failed", "I could not repair it.");
      writeFileSync(join(checkout, file), text.replace("BAD", "good"));
      return tirionResult("succeeded", "Repaired.");
    },
    urlOf: () => target.url,
    now: () => clock.now,
    sleep: async (ms: number) => {
      clock.now += ms;
      duringSleep.shift()?.();
    },
    retryWait: async () => undefined,
    stateDir: join(target.dir, "state"),
    runsDir: join(target.dir, "runs"),
  } satisfies NightDeps;
  const settings: Settings = {
    repo: REPO,
    workdir: join(target.dir, "work"),
    hours: 0.5,
    tirion: "real",
    projectKey: "crew_target",
    limits: { tirionRunsPerHour: 4, tirionRunsPerNight: 20, modelCalls: 400 },
    checkReruns: 2,
  };

  const open = (changes: Partial<Settings> = {}, replaced: NightDeps = {}) =>
    openNight({ ...settings, ...changes }, { ...deps, ...replaced });
  const run = async (changes?: Partial<Settings>, replaced?: NightDeps) =>
    (await open(changes, replaced)).run();
  const runFile = (name: string, folder = "2026-12-21") =>
    readFileSync(join(deps.runsDir, folder, name), "utf8");
  // Without the chain field, which has tests of its own.
  const logLines = (pattern: RegExp) =>
    runFile("night-shift.log").split("\n").map((line) => line.replace(/ chain=[0-9a-f]{12}$/, "")).filter((line) => pattern.test(line));
  const results = () => JSON.parse(runFile("results.json")) as PrResult[];
  const verdicts = () => Object.fromEntries(results().map(({ pr, verdict }) => [pr, verdict]));
  const reasonOf = (pr: number) => results().find((result) => result.pr === pr)?.reason;
  return {
    target, clock, duringSleep, tirionTasks, sonar, deps, settings,
    open, run, runFile, logLines, results, verdicts, reasonOf,
  };
}

describe("a night", () => {
  it("gives five different pull requests their verdict, comment, label and place in the report", async () => {
    const night = setup({});
    const { target } = night;
    const docs = { "docs.md": "docs\n" };
    target.openPr({ ...docs, "src/one.txt": "ok\n" });
    target.openPr({ "src/two.txt": "two\n" });
    target.openPr({ ...docs, "src/three.txt": "BAD\n" }, "Fixes #9 by @octocat");
    target.openPr({ ...docs, "src/four.txt": "WORSE\n" });
    target.openPr({ "src/five.txt": "ok\n" });
    target.commit("main", { "src/two.txt": "two\n" });
    const authorHeads = [1, 2, 3, 4, 5].map((pr) => target.sha(`pr/${pr}`));
    const mainSha = target.sha("main");

    await night.run();

    expect(night.verdicts()).toEqual({
      1: "ready", 2: "outdated", 3: "repaired", 4: "needs-human", 5: "ready",
    });
    expect(night.reasonOf(4)).toBe("the repair gave up after 3 attempts, still failing: lint");
    expect(night.reasonOf(5)).toContain("also failing on main: docs");
    for (const [pr, verdict] of Object.entries(night.verdicts())) {
      const { labels, comments } = target.pr(Number(pr));
      expect(labels).toEqual([`nightshift:${verdict}`]);
      expect(comments).toHaveLength(1);
      expect(comments[0]?.body).toContain(`**PR Goalie: ${verdict}**`);
    }
    expect(target.pr(4).comments[0]?.body).toContain("src/four.txt:WORSE");

    // The repair is on the crew's branch, with the PR's text made harmless.
    const repairPr = target.repairPrOf(3);
    expect(repairPr).toMatchObject({
      draft: true, base: "main", title: "[nightshift] PR 3: no. 9 by octocat",
    });
    expect(target.git(target.url, "show", "nightshift/pr-3:src/three.txt")).toBe("good");
    expect(target.repairPrOf(2)).toBeUndefined();
    // The authors' branches and main are as they were.
    expect([1, 2, 3, 4, 5].map((pr) => target.sha(`pr/${pr}`))).toEqual(authorHeads);
    expect(target.sha("main")).toBe(mainSha);

    const report = night.runFile("report.md");
    expect(report).toMatch(/^# PR Goalie report, night of 2026-12-21\n/);
    expect(report).toContain("| ready | 2 | #1, #5 |");
    expect(report).toContain("| needs-human | 1 | #4 |");
    expect(report).toContain("- Tirion runs: 4 of 20 used");

    expect(night.logLines(/ started queued=5$/)[0]).toMatch(/^\S+\+00:00 /);
    expect(night.logLines(/pr=3 step=handoff from=diagnoser to=fixer/)).toHaveLength(1);
    expect(night.logLines(/pr=5 step=handoff from=diagnoser to=human/)).toHaveLength(1);
    expect(night.logLines(/step=tirion mode=real/)).toHaveLength(4);
    expect(night.logLines(/step=budget tirion_runs=/)).toHaveLength(4);
    for (const step of ["sync", "check", "publish", "sonar", "repair", "republish", "resonar", "verdict"]) {
      expect(night.logLines(new RegExp(`pr=3 step=${step} `))).toHaveLength(1);
    }
    expect(night.logLines(/ finished /)).toHaveLength(1);

    // Without a model: said openly, and nothing is investigated, sent back or learned.
    expect(report.split("\n")[2]).toContain("The agents ran without a model");
    expect(report).toContain("- Nothing new.");
    expect(night.logLines(/note="The agents ran without a model/)).toHaveLength(1);
    expect(night.logLines(/step=lesson|from=reviewer/)).toEqual([]);
    expect(night.tirionTasks[0]).toMatch(/^This pull request's checks/);
    expect(JSON.parse(night.runFile("repairs/pr-3.json"))).toMatchObject({ status: "repaired" });
  });

  it("carries on at the sonar step after a kill, without touching finished pull requests", async () => {
    const night = setup();
    const { target, sonar } = night;
    for (const name of ["one", "two", "three"]) target.openPr({ [`src/${name}.txt`]: "ok\n" });

    // The first program never gets past waiting for the third PR's analysis.
    const reached = new Promise<void>((resolve) => {
      const hanging: SonarClient = {
        ...sonar,
        waitForAnalysis: (key, pr, sha) => {
          if (pr !== target.repairPrOf(3)?.number) return sonar.waitForAnalysis(key, pr, sha);
          resolve();
          return new Promise(() => undefined);
        },
      };
      void night.run({}, { sonar: hanging });
    });
    await reached;
    const writesBefore = target.writes.length;

    await night.run();

    expect(night.verdicts()).toEqual({ 1: "ready", 2: "ready", 3: "ready" });
    expect(night.logLines(/ resumed skipped=2 resuming_pr=3 resuming_step=sonar$/)).toHaveLength(1);
    for (const pr of [1, 2, 3]) {
      for (const step of ["sync", "publish", "sonar", "verdict"]) {
        expect(night.logLines(new RegExp(`pr=${pr} step=${step} `))).toHaveLength(1);
      }
    }
    const later = target.writes.slice(writesBefore).join("\n");
    expect(later).toMatch(/issues\/3\/comments/);
    expect(later).not.toMatch(/issues\/[12]\//);
    expect(night.logLines(/main .*from before the restart/)).toHaveLength(1);
  });

  it("reads the gate again after a repair, and lets the second result decide", async () => {
    const night = setup();
    const { target, sonar } = night;
    target.openPr({ "src/one.txt": "BAD\n" });
    const analysed: string[] = [];
    await night.run({}, {
      sonar: {
        ...sonar,
        waitForAnalysis: async (key, pr, sha) => {
          expect(sha).toBe(target.sha("nightshift/pr-1"));
          analysed.push(sha);
          return sonar.waitForAnalysis(key, pr, sha);
        },
        getGate: async () =>
          analysed.length < 2
            ? { status: "passed", failedConditions: [] }
            : { status: "failed", failedConditions: [{ metric: "new_bugs", actual: "1", threshold: "0" }] },
      },
    });
    expect(new Set(analysed).size).toBe(2);
    expect(night.reasonOf(1)).toBe("the SonarQube gate failed: new_bugs is 1 (threshold 0)");
  });

  it.each<[string, () => Promise<never> | Promise<{ status: "timeout" }>]>([
    ["times out", async () => ({ status: "timeout" })],
    ["cannot be read", () => Promise.reject(new Error("status 500 hunter2-hunter2"))],
  ])("never takes an analysis that %s for a pass", async (_name, waitForAnalysis) => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "ok\n" });
    await night.run({}, { sonar: { ...night.sonar, waitForAnalysis } });
    expect(night.reasonOf(1)).toBe("the SonarQube result never arrived");
    expect(night.target.pr(1).comments[0]?.body).toContain("SonarQube: not analysed.");
    expect(night.runFile("night-shift.log")).not.toContain("hunter2");
  });

  it("has Tirion repair what SonarQube found, with the hotspots", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "ok\n" });
    let polls = 0;
    await night.run({}, {
      sonar: {
        ...night.sonar,
        waitForAnalysis: async () => {
          polls += 1;
          return { status: "analysed", analysisDate: "today" };
        },
        getGate: async () => ({ status: polls < 2 ? "failed" : "passed", failedConditions: [] }),
        getHotspots: async () => [
          { rule: "ts:S1", file: "src/one.txt", line: 1, message: "Risky", status: "TO_REVIEW" },
        ],
      },
      runTirion: async (task, checkout) => {
        expect(task).toContain("ts:S1 at src/one.txt:1: Security hotspot: Risky");
        writeFileSync(join(checkout, "src/one.txt"), "safer\n");
        return tirionResult("succeeded", "Done.");
      },
    });
    expect(night.verdicts()).toEqual({ 1: "repaired" });
  });

  it("reports a pull request it cannot process, and goes on", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "ok\n" });
    night.target.openPr({ "src/two.txt": "ok\n" });
    const gh: NightDeps["gh"] = (args, input) =>
      args.includes(`repos/${REPO}/issues/1/comments?per_page=100`)
        ? Promise.reject(new Error("HTTP 502"))
        : night.target.gh(args, input);
    await night.run({}, { gh });
    expect(night.verdicts()).toEqual({ 1: "needs-human", 2: "ready" });
    expect(night.reasonOf(1)).toContain("could not be processed");
  });

  it("does not call a pull request ready when there was nothing to check it with", async () => {
    const night = setup({ "nightshift.yml": "checks: []\n" });
    night.target.openPr({ "src/one.txt": "ok\n" });
    await night.run();
    expect(night.reasonOf(1)).toBe("no checks were run");
  });
});

describe("repairs", () => {
  it("stop when the budget is used", async () => {
    const night = setup();
    for (const name of ["one", "two"]) night.target.openPr({ [`src/${name}.txt`]: "BAD\n" });
    await night.run({ limits: { ...night.settings.limits, tirionRunsPerNight: 1 } });
    expect(night.verdicts()).toEqual({ 1: "repaired", 2: "needs-human" });
    expect(night.reasonOf(2)).toMatch(/^repair budget used; failing .*: lint$/);
    expect(night.tirionTasks).toHaveLength(1);
  });

  it("pause for 30 minutes at Tirion's usage limit, and start again after it", async () => {
    const night = setup();
    const { target, clock, duringSleep } = night;
    for (const name of ["one", "two", "three"]) target.openPr({ [`src/${name}.txt`]: "BAD\n" });
    // Ten minutes later the pause still holds, and after thirty it is over.
    duringSleep.push(
      () => target.commit("pr/2", { "other.txt": "1\n" }),
      () => undefined,
      () => target.commit("pr/3", { "other.txt": "1\n" }),
    );
    const from = clock.now;
    const runs: number[] = [];
    await night.run({ hours: 1 }, {
      runTirion: (task, checkout) => {
        runs.push((clock.now - from) / MINUTE);
        return runs.length === 1
          ? Promise.resolve(tirionResult("failed", "You have hit your usage limit."))
          : night.deps.runTirion(task, checkout);
      },
    });
    expect(runs).toEqual([0, 30]);
    expect(night.verdicts()).toEqual({ 1: "needs-human", 2: "needs-human", 3: "repaired" });
    expect(night.reasonOf(1)).toContain("Tirion's account reached its limit");
    expect(night.reasonOf(2)).toContain("repairs are paused");
    expect(night.logLines(/step=repairs-paused until=2026-12-21T21:30:00.000Z/)).toHaveLength(1);
    expect(night.logLines(/pr=3 step=repairs-resumed/)).toHaveLength(1);
  });

  it("are vetoed by the Reviewer, and model calls are counted across a restart", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "BAD\n" });
    const budgets: (number | undefined)[] = [];
    const answers = {
      Diagnose: { cause: "pr-bug", summary: "Bad text.", repairable: true, advice: "Look at one." },
      Review: { approve: false, concerns: ["It hides the bug."], explanation: "Text changed." },
      Write: { summary: "A short night." },
    };
    const getModel: NightDeps["getModel"] = ({ maxModelCalls } = {}) => {
      budgets.push(maxModelCalls);
      const model = functionModel({
        respond: ({ messages }) => {
          const prompt = JSON.stringify(messages.at(-1)?.content);
          const found = Object.entries(answers).find(([start]) => prompt.startsWith(`"${start}`));
          return JSON.stringify(found?.[1]);
        },
      });
      return withCallBudget(model, { maxCalls: maxModelCalls });
    };
    const night1 = await night.open({}, {
      getModel,
      sleep: () => night1.stop("SIGTERM"),
    });
    await night1.run();
    expect(night.reasonOf(1)).toBe("the Reviewer vetoed the repair: It hides the bug.");
    expect(night.tirionTasks[0]).toMatch(/^A first look .*Look at one\.\n/);
    expect(night.logLines(/from=reviewer to=human/)).toHaveLength(1);
    expect(night.logLines(/stopped by SIGTERM/)).toHaveLength(1);
    expect(night.logLines(/ finished /)).toHaveLength(0);
    expect(night.runFile("report.md")).toContain("- Model calls: 2 of 400 used");

    await night.run({}, { getModel });
    expect(budgets).toEqual([400, 398]);
    expect(night.runFile("report.md")).toContain("A short night.");
  });

  it.each([
    ["fake", "the repair gave up after 3 attempts"],
    ["off", "repairs are switched off"],
  ] as const)("are marked as a dry run with --tirion %s", async (tirion, reason) => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "BAD\n" });
    await night.run({ tirion });
    expect(night.tirionTasks).toEqual([]);
    expect(night.reasonOf(1)).toContain(reason);
    const notice = `DRY RUN (--tirion ${tirion})`;
    expect(night.runFile("report.md").split("\n")[0]).toContain(notice);
    expect(night.logLines(/note=/)[0]).toContain(notice);
    expect(night.target.pr(1).comments[0]?.body).toContain(notice);

    // A real night on the same date does the work, in a folder of its own.
    await night.run();
    expect(night.runFile("report.md", "2026-12-21-2")).toContain("| repaired | 1 | #1 |");
  });

  it("skip the gate without SONAR_PROJECT_KEY, say so everywhere, and never call a pull request ready on it", async () => {
    const night = setup();
    const asked = vi.fn(async () => ({ status: "analysed" as const, analysisDate: "today" }));
    night.target.openPr({ "src/one.txt": "ok\n" });
    night.target.openPr({ "src/two.txt": "BAD\n" });
    await night.run({ projectKey: null }, { sonar: { ...night.sonar, waitForAnalysis: asked } });
    expect(asked).not.toHaveBeenCalled();
    expect(night.verdicts()).toEqual({ 1: "ready", 2: "repaired" });
    for (const pr of [1, 2]) {
      expect(night.reasonOf(pr)).toContain("the SonarQube gate was skipped: SONAR_PROJECT_KEY is not set");
      expect(night.reasonOf(pr)).not.toMatch(/gate passed/);
    }
    expect(night.logLines(/pr=1 step=sonar /)[0]).toContain("result=skipped");
    expect(night.logLines(/pr=2 step=resonar /)[0]).toContain("result=skipped");
    expect(night.logLines(/note="FALLBACK: SONAR_PROJECT_KEY/)).toHaveLength(1);
    expect(night.runFile("report.md").split("\n")[0]).toContain(NO_SONAR_NOTICE);
    expect(night.target.pr(1).comments[0]?.body).toContain("gate skipped, no SONAR_PROJECT_KEY");
    expect(JSON.parse(night.runFile("receipts/pr-1.json"))).toMatchObject({ sonar: { status: "skipped" } });
  });

  it("try no repair without tirion on PATH, and set aside the pull requests that need one", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "ok\n" });
    night.target.openPr({ "src/two.txt": "BAD\n" });
    await night.run({}, { tirionAvailable: false });
    expect(night.tirionTasks).toEqual([]);
    expect(night.verdicts()).toEqual({ 1: "ready", 2: "needs-human" });
    expect(night.reasonOf(2)).toContain("tirion is not on PATH, so no repair was tried");
    expect(night.logLines(/pr=2 step=tirion result=not-started/)[0]).toContain("tirion is not on PATH");
    expect(night.logLines(/note="FALLBACK: tirion is not on PATH/)).toHaveLength(1);
    expect(night.logLines(/Tirion is real/)).toEqual([]);
    expect(night.runFile("report.md").split("\n")[0]).toContain(NO_TIRION_NOTICE);
    expect(night.target.pr(2).comments[0]?.body).toContain(NO_TIRION_NOTICE);
  });

  it("has no fallback notice when everything is set", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "ok\n" });
    await night.run({}, { tirionAvailable: true });
    expect(night.logLines(/FALLBACK/)).toEqual([]);
    expect(night.runFile("report.md")).not.toContain("FALLBACK");
    expect(night.reasonOf(1)).toBe("nothing blocks it, and the crew changed no code");
  });

  it("do not resolve a conflict once the budget is used", async () => {
    const night = setup();
    night.target.openPr({ "src/main.txt": "BAD\n" });
    night.target.openPr({ "src/main.txt": "theirs\n" });
    night.target.commit("main", { "src/main.txt": "ours\n" });
    await night.run({ tirion: "off" });
    expect(night.reasonOf(2)).toBe("repairs are switched off; conflicts with main are unresolved");
    expect(night.target.repairPrOf(2)).toBeUndefined();
  });
});

describe("a crew with a model", () => {
  it("sends a repair back, learns from it, and uses the lesson for a later pull request", async () => {
    const night = setup();
    const { target } = night;
    target.openPr({ "src/one.txt": "ok\n" });
    target.openPr({ "src/two.txt": "BAD\n" });
    target.openPr({ "src/three.txt": "BAD\n" });
    target.openPr({ "src/four.txt": "WORSE\n" });
    target.openPr({ "src/five.txt": "ok\n" });
    const files: Record<number, string> = { 2: "src/two.txt", 3: "src/three.txt", 4: "src/four.txt" };

    const getModel = crewModel((agent, pr, prompt, turn) => {
      if (agent === "Write") return SUMMARY;
      if (agent === "Review") {
        const isFirst = pr === 2 && !prompt.includes("your objection");
        return isFirst ? handsTo("fixer", OBJECTION) : APPROVAL;
      }
      if (turn === 1) return calls(["read_file", { path: files[pr]! }], ["rerun_check", { name: "lint" }]);
      return handsTo("fixer", pr === 4 ? { ...FINDING, cause: "environment" } : FINDING);
    });
    await night.run({}, { getModel });

    expect(night.verdicts()).toEqual({
      1: "ready", 2: "repaired", 3: "repaired", 4: "needs-human", 5: "ready",
    });
    // Two repairs of PR 2, one of PR 3, and none of PR 4.
    expect(night.tirionTasks).toHaveLength(3);
    expect(night.tirionTasks[0]).not.toContain("objected");
    expect(night.tirionTasks[1]).toContain("a reviewer objected. Repair it without this fault: It hides the bug.");
    expect(night.tirionTasks[2]).toContain(
      "These hints can be wrong:\n- From pull request 2: lint: Cause: pr-bug. Fixed: The bad word was replaced.",
    );
    expect(night.tirionTasks[2]).toMatch(/- Do not push\.$/);

    const handoffs = night.logLines(/step=handoff/).map((line) => line.replace(/^.*?pr=/, ""));
    expect(handoffs).toEqual([
      '2 step=handoff from=diagnoser to=fixer reason="pr-bug: Bad text."',
      '2 step=handoff from=reviewer to=fixer reason="It hides the bug."',
      '3 step=handoff from=diagnoser to=fixer reason="pr-bug: Bad text."',
      '4 step=handoff from=diagnoser to=human reason="environment: Bad text." ' +
        'overruled="asked for the fixer, but environment is never repaired"',
    ]);
    expect(night.logLines(/pr=2 step=lesson-stored/)).toHaveLength(1);
    expect(night.logLines(/step=lesson-used/)).toHaveLength(1);
    expect(night.logLines(/pr=3 step=lesson-used from_pr=2 /)).toHaveLength(1);

    expect(target.pr(2).comments[0]?.body).toContain(
      [
        "**How the crew handled this**",
        "",
        "1. Diagnoser: read src/two.txt 1-1; re-ran lint: failed again",
        "2. Diagnoser to Fixer: pr-bug: Bad text.",
        "3. Reviewer to Fixer: It hides the bug.",
      ].join("\n"),
    );
    expect(target.pr(4).comments[0]?.body).toContain("environment is never repaired");
    expect(target.pr(1).comments[0]?.body).not.toContain("How the crew");

    const report = night.runFile("report.md");
    expect(report).toContain("- Nurse · Diagnoser to Builder · Fixer (Tirion): 2 (#2, #3)");
    expect(report).toContain("- Guard · Reviewer back to Builder · Fixer (Tirion): 1 (#2)");
    expect(report).toContain("- Set aside for you: 1 (#4)");
    expect(report).toContain("- From #2: lint: Cause: pr-bug.");
    expect(report).toContain("- Earlier lessons used: 1");
    expect(report).not.toContain("without a model");
    expect(JSON.parse(night.runFile("repairs/pr-2-sent-back.json"))).toMatchObject({ status: "repaired" });
  });

  it("gives a repair to a human after a second objection, and remembers why", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "BAD\n" });
    const getModel = crewModel((agent) => {
      if (agent === "Write") return SUMMARY;
      return handsTo("fixer", agent === "Review" ? OBJECTION : FINDING);
    });
    await night.run({}, { getModel });
    expect(night.reasonOf(1)).toBe("the Reviewer vetoed the repair: It hides the bug.");
    expect(night.tirionTasks).toHaveLength(2);
    expect(night.logLines(/from=reviewer to=human .*sent back only once/)).toHaveLength(1);
    expect(night.logLines(/step=lesson-stored lesson=.*Not enough: It hides the bug/)).toHaveLength(1);
  });

  it("does not send a repair back when the budget is used", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "BAD\n" });
    const getModel = crewModel((agent) => {
      if (agent === "Write") return SUMMARY;
      return handsTo("fixer", agent === "Review" ? OBJECTION : FINDING);
    });
    const limits = { ...night.settings.limits, tirionRunsPerNight: 1 };
    await night.run({ limits }, { getModel });
    expect(night.verdicts()).toEqual({ 1: "needs-human" });
    expect(night.tirionTasks).toHaveLength(1);
    expect(night.logLines(/from=reviewer to=human .*but repair budget used/)).toHaveLength(1);
  });

  it("learns from a repair it gave up, and not from one whose gate failed", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "WORSE\n" });
    night.target.openPr({ "src/two.txt": "BAD\n" });
    const getModel = crewModel((agent) => {
      if (agent === "Write") return SUMMARY;
      return agent === "Review" ? APPROVAL : handsTo("fixer", FINDING);
    });
    const getGate: SonarClient["getGate"] = async (_key, pr) => ({
      status: pr === night.target.repairPrOf(2)?.number && night.tirionTasks.length > 3 ? "failed" : "passed",
      failedConditions: [],
    });
    await night.run({}, { getModel, sonar: { ...night.sonar, getGate } });
    expect(night.verdicts()).toEqual({ 1: "needs-human", 2: "needs-human" });
    const stored = night.logLines(/step=lesson-stored/);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatch(/pr=1 .*Not enough: gave up after 3 attempts.*Tried: I could not repair it/);
  });

  it("works by plain rules once its call budget is used, and says so", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "BAD\n" });
    const getModel = crewModel(() => handsTo("fixer", FINDING));
    const limits = { ...night.settings.limits, modelCalls: 1 };
    await night.run({ limits }, { getModel });
    expect(night.verdicts()).toEqual({ 1: "repaired" });
    expect(night.logLines(/pr=1 step=repair .*without_model=true/)).toHaveLength(1);
    expect(night.runFile("report.md")).toContain("The agents ran without a model for #1:");
    expect(night.logLines(/step=lesson-stored/)).toEqual([]);
  });
});

describe("the Guard", () => {
  it("refuses a repair that switches a check off, keeps it off the branch, and remembers it", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "BAD\n" });
    await night.run({}, {
      runTirion: async (_task, checkout) => {
        writeFileSync(join(checkout, "src/one.txt"), "good // eslint-disable-line\n");
        return tirionResult("succeeded", "Repaired.");
      },
    });
    expect(night.reasonOf(1)).toBe("the Guard's rule refused the repair: a comment that switches a check off was added");
    expect(night.logLines(/pr=1 step=guard result=refused rule="a comment that switches a check off was added" files=src\/one.txt/)).toHaveLength(1);
    expect(night.logLines(/pr=1 step=lesson-stored lesson=.*Not enough: the Guard's rule refused/)).toHaveLength(1);
    expect(night.logLines(/from=reviewer/)).toEqual([]);
    expect(night.target.git(night.target.url, "show", "nightshift/pr-1:src/one.txt")).toBe("BAD");
    expect(night.runFile("report.md")).toContain("| needs-human | 1 | #1 |");
  });

  it("lets an honest repair through, and gives its verdict a receipt", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "BAD\n" });
    night.target.openPr({ "src/two.txt": "ok\n" });
    await night.run();
    expect(night.verdicts()).toEqual({ 1: "repaired", 2: "ready" });
    expect(night.logLines(/pr=1 step=guard result=passed/)).toHaveLength(1);

    const receipt = JSON.parse(night.runFile("receipts/pr-1.json"));
    expect(receipt).toMatchObject({
      pr: 1, verdict: "repaired",
      commits: { head: night.target.sha("pr/1"), repaired: night.target.sha("nightshift/pr-1") },
      sonar: { status: "passed", analysedCommit: night.target.sha("nightshift/pr-1") },
      repair: { status: "repaired" },
    });
    expect(receipt.checks.map(({ name, exitCode }: { name: string; exitCode: number }) => `${name}:${exitCode}`)).toEqual([
      "install:null", "lint:0", "docs:0",
    ]);
    expect(receipt.guard.every(({ passed }: { passed: boolean }) => passed)).toBe(true);
    expect(night.runFile("receipts/pr-2.md")).toContain("# Receipt for pull request 2");
    expect(night.target.pr(1).comments[0]?.body).toContain("<details><summary>Receipt</summary>");
  });

  it("refuses a resolution of conflicts that drops a test of the pull request", async () => {
    const night = setup({ "docs.md": "docs\n", "tests/a.test.js": 'it("a", () => {});\n' });
    const { target } = night;
    target.openPr({ "tests/a.test.js": 'it("a", () => {});\nit("b", () => {});\n' });
    target.commit("main", { "tests/a.test.js": 'it("main", () => {});\n' });
    await night.run({}, {
      runTirion: async (_task, checkout) => {
        writeFileSync(join(checkout, "tests/a.test.js"), 'it("main", () => {});\n');
        return tirionResult("succeeded", "Kept main's side.");
      },
    });
    expect(night.reasonOf(1)).toBe("the Guard's rule refused the repair: a test file has fewer test cases than before");
    expect(night.logLines(/pr=1 step=guard result=refused/)).toHaveLength(1);
    expect(night.logLines(/pr=1 step=sync result=unresolved/)).toHaveLength(1);
    expect(night.logLines(/pr=1 step=lesson-stored lesson="merge-conflict: Not enough/)).toHaveLength(1);
  });
});

describe("merge-order advice", () => {
  it("tests the good pull requests that share a file, at the end of the night, and reports it", async () => {
    const night = setup();
    night.target.openPr({ "src/same.txt": "one\n" });
    night.target.openPr({ "src/same.txt": "two\n" });
    night.target.openPr({ "src/three.txt": "three\n" });
    await night.run();
    expect(night.verdicts()).toEqual({ 1: "ready", 2: "ready", 3: "ready" });
    expect(JSON.parse(night.runFile("merge-order.json"))).toMatchObject({
      prs: [1, 2, 3], pairsChecked: 1, conflicts: [[1, 2]], free: [3], order: [3, 1, 2],
    });
    const report = night.runFile("report.md");
    expect(report).toContain("## Merge order\n\n1 of 3 can be merged in any order.");
    expect(report).toContain("- These conflict with each other: #1, #2.");
    expect(report).toContain("- Suggested order: #3, #1, #2");
    expect(night.logLines(/note="merge order: 1 of 3/)).toHaveLength(1);
    expect(night.target.branches().filter((name) => !name.startsWith("nightshift/") && !name.startsWith("pr/"))).toEqual(["main"]);
  });
});

describe("a flaky check", () => {
  it("is run again, counted as passing, and noted, without a diagnosis or a repair", async () => {
    const counter = (await import("node:os")).tmpdir();
    const id = `goalie-flaky-${process.pid}-${Date.now()}`;
    const flaky = `f=${counter}/${id}-$(basename "$PWD"); n=$(cat $f 2>/dev/null || echo 0); echo $((n+1)) > $f; [ "$n" -ge 1 ]`;
    const night = setup({ "docs.md": "docs\n", "nightshift.yml": `checks:\n  - { name: race, command: '${flaky}' }\n` });
    night.target.openPr({ "src/one.txt": "ok\n" });
    await night.run();
    expect(night.verdicts()).toEqual({ 1: "ready" });
    expect(night.tirionTasks).toEqual([]);
    expect(night.logLines(/pr=1 step=flaky check=race result="failed 1 of 2 runs"/)).toHaveLength(1);
    expect(night.logLines(/step=handoff/)).toEqual([]);
    expect(night.target.pr(1).comments[0]?.body).toContain("Flaky, counted as passing: race: failed 1 of 2 runs.");
    expect(JSON.parse(night.runFile("receipts/pr-1.json")).flaky).toEqual(["race: failed 1 of 2 runs"]);
    expect(night.runFile("report.md")).toContain("## Flaky checks\n\n- #1: race failed 1 of 2 runs");
  });
});

describe("watch mode", () => {
  it("works on new commits, new pull requests and a new main, and on nothing else", async () => {
    const night = setup();
    const { target, duringSleep } = night;
    target.openPr({ "src/one.txt": "ok\n" });
    target.openPr({ "src/two.txt": "ok\n" });
    const synced = () => night.logLines(/step=sync /).map((line) => Number(/pr=(\d+)/.exec(line)?.[1]));
    const seen: number[][] = [];
    duringSleep.push(
      () => {
        seen.push(synced());
        target.commit("pr/2", { "src/two.txt": "BAD\n" });
      },
      () => seen.push(synced()),
      () => {
        seen.push(synced());
        target.commit("main", { "src/new.txt": "ok\n" });
      },
      () => seen.push(synced()),
    );
    await night.run({ hours: 0.75 });
    expect(seen).toEqual([[1, 2], [1, 2, 2], [1, 2, 2], [1, 2, 2, 1, 2]]);
    expect(night.verdicts()).toEqual({ 1: "ready", 2: "repaired" });
    expect(target.pr(2).comments).toHaveLength(1);
    expect(night.logLines(/note="main \w+: checks pass"/)).toHaveLength(2);
  });

  it("works on the oldest pull requests only, with --max-prs", async () => {
    const night = setup();
    for (const name of ["one", "two", "three"]) night.target.openPr({ [`src/${name}.txt`]: "ok\n" });
    await night.run({ maxPrs: 2 });
    expect(night.verdicts()).toEqual({ 1: "ready", 2: "ready" });
    expect(night.target.branches()).not.toContain("nightshift/pr-3");
  });

  it("goes on when looking for changes fails", async () => {
    const night = setup();
    night.target.openPr({ "src/one.txt": "ok\n" });
    let isDown = false;
    night.duringSleep.push(() => void (isDown = true), () => void (isDown = false));
    const gh: NightDeps["gh"] = (args, input) =>
      isDown ? Promise.reject(new Error("offline")) : night.target.gh(args, input);
    await night.run({}, { gh });
    expect(night.logLines(/could not look for changes/)).toHaveLength(1);
    expect(night.logLines(/ finished /)).toHaveLength(1);
  });
});

describe("the clock and the hourly limit", () => {
  it("ends properly when the wall clock jumps past the deadline, as after a laptop's sleep", async () => {
    const night = setup();
    const { clock } = night;
    night.target.openPr({ "src/one.txt": "ok\n" });
    // The wait never ends by itself, as a timer that does not count the time asleep. The clock jumps.
    const sleep = () => {
      setTimeout(() => void (clock.now += 10 * 60 * MINUTE), 30);
      return new Promise<void>(() => undefined);
    };
    await night.run({ hours: 1 }, { sleep, watchEveryMs: 5 });
    expect(night.verdicts()).toEqual({ 1: "ready" });
    expect(night.logLines(/ finished /)).toHaveLength(1);
    expect(night.runFile("report.md")).toContain("| ready | 1 | #1 |");
  });

  const hourly = (hours: number) => ({ hours, limits: { tirionRunsPerHour: 1, tirionRunsPerNight: 20, modelCalls: 400 } });

  it("has a pull request wait for the hourly limit, and repair it once a run is free", async () => {
    const night = setup();
    const { target, clock } = night;
    for (const name of ["one", "two", "three"]) target.openPr({ [`src/${name}.txt`]: "BAD\n" });
    const from = clock.now;
    const runs: number[] = [];
    await night.run(hourly(3), {
      runTirion: (task, checkout) => {
        runs.push((clock.now - from) / MINUTE);
        return night.deps.runTirion(task, checkout);
      },
    });
    expect(runs).toEqual([0, 60, 120]);
    expect(night.verdicts()).toEqual({ 1: "repaired", 2: "repaired", 3: "repaired" });
    expect(night.logLines(/step=repairs-paused until=2026-12-21T22:00:00.000Z reason="hourly repair limit"/)).not.toHaveLength(0);
    expect(night.logLines(/step=repairs-resumed/).length).toBeGreaterThan(0);
    expect(night.logLines(/step=tirion result=not-started/)).toEqual([]);
  });

  it("sets a pull request aside only when the hourly limit leaves no run before the night ends", async () => {
    const night = setup();
    for (const name of ["one", "two", "three"]) night.target.openPr({ [`src/${name}.txt`]: "BAD\n" });
    await night.run(hourly(1.5));
    expect(night.verdicts()).toEqual({ 1: "repaired", 2: "repaired", 3: "needs-human" });
    expect(night.reasonOf(3)).toContain("repair budget used: the hourly limit allows no run before the night ends");
  });

  it("still sets a pull request aside at once when the limit for the night is used", async () => {
    const night = setup();
    for (const name of ["one", "two"]) night.target.openPr({ [`src/${name}.txt`]: "BAD\n" });
    await night.run({ hours: 3, limits: { tirionRunsPerHour: 1, tirionRunsPerNight: 1, modelCalls: 400 } });
    expect(night.verdicts()).toEqual({ 1: "repaired", 2: "needs-human" });
    expect(night.reasonOf(2)).toMatch(/^repair budget used; failing/);
  });
});

it("does not start with model settings that cannot work", async () => {
  const night = setup();
  night.target.openPr({ "src/one.txt": "ok\n" });
  await expect(night.open({}, { env: { OMEGA_MODEL: "anthropic:claude-sonnet-5-5" } })).rejects.toThrow(
    "ANTHROPIC_API_KEY",
  );
  expect(night.target.writes).toEqual([]);
});
