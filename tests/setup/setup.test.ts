import { describe, expect, it, vi } from "vitest";
import { formatValue, parseEnvFile, setEnvValues, withEnvIgnored } from "../../src/setup/env-file.js";
import { main, parseSetupArgs } from "../../src/setup/main.js";
import { runSetup, type SetupIo } from "../../src/setup/setup.js";

const KEY = "sk-secret-1234567890-abcdef";

describe("the .env file", () => {
  it("reads names and values, quotes, export, comments and blank lines", () => {
    const text = "# a comment\nexport A=1\nB='two words'\nC=\"x # y\"\nD=plain # note\n\nE=\nA=again\n";
    expect(parseEnvFile(text)).toEqual({ A: "again", B: "two words", C: "x # y", D: "plain", E: "" });
  });

  it("writes plain values bare, others quoted, and refuses what it cannot write", () => {
    expect(formatValue("crew/target")).toBe("crew/target");
    expect(formatValue("a b")).toBe("'a b'");
    expect(formatValue("it's")).toBe('"it\'s"');
    expect(() => formatValue("a\nb")).toThrow("line break");
    expect(() => formatValue(`'"`)).toThrow("quote");
  });

  it("adds new values, fills a blank one, keeps the rest, and never replaces a value unasked", () => {
    const text = "# keep me\nA=1\nB=\n";
    expect(setEnvValues(text, { B: "2", C: "3" })).toBe("# keep me\nA=1\nB=2\nC=3\n");
    expect(() => setEnvValues(text, { A: "9" })).toThrow("A is already set");
    expect(setEnvValues(text, { A: "9" }, new Set(["A"]))).toBe("# keep me\nA=9\nB=\n");
    expect(setEnvValues("", { A: "1" })).toBe("A=1\n");
  });

  it("keeps .env in .gitignore", () => {
    expect(withEnvIgnored("node_modules\n.env\n")).toBeNull();
    expect(withEnvIgnored("/.env")).toBeNull();
    expect(withEnvIgnored("node_modules")).toBe("node_modules\n.env\n");
    expect(withEnvIgnored(".env.example\n")).toBe(".env.example\n.env\n");
    expect(withEnvIgnored(null)).toBe(".env\n");
  });
});

/** A terminal that gives the answers in turn, and files kept in memory. */
function fakeIo(answers: string[], changes: Partial<SetupIo> = {}) {
  const printed: string[] = [];
  const questions: string[] = [];
  const secrets: string[] = [];
  const files = { env: changes.envFile ?? null, gitignore: changes.gitignore ?? ".env\n" };
  const answer = async (question: string) => {
    questions.push(question);
    return answers.shift() ?? "";
  };
  const io: SetupIo = {
    env: { PATH: "/bin" },
    fileExists: (path) => ["/bin/git", "/bin/gh", "/bin/tirion"].includes(path),
    ask: answer,
    askSecret: async (question) => {
      secrets.push(question);
      return answer(question);
    },
    print: (line) => printed.push(line),
    writeEnvFile: (text) => {
      files.env = text;
    },
    writeGitignore: (text) => {
      files.gitignore = text;
    },
    keyGroupsFor: (model) => {
      if (model.startsWith("nope:")) throw new Error("unknown vendor");
      return model.startsWith("ollama:") ? [] : [["ANTHROPIC_API_KEY"]];
    },
    ...changes,
    envFile: files.env,
    gitignore: files.gitignore,
  };
  return { io, printed, questions, secrets, files };
}

describe("runSetup", () => {
  it("reports each item as ok or missing, with how to fix it, and only reports with --check", async () => {
    const { io, printed, questions, files } = fakeIo([]);
    expect(await runSetup(io, { check: true })).toBe(0);
    expect(printed).toContain("  ok       gh on PATH");
    expect(printed).toContainEqual(expect.stringMatching(/^ {2}missing {2}SONAR_PROJECT_KEY set \(optional\): .*gate steps are skipped/));
    expect(printed.at(-1)).toBe("The night can start: npm start -- --repo owner/name");
    expect(questions).toEqual([]);
    expect(files.env).toBeNull();
  });

  it("exits with 1 under --check when the night cannot start", async () => {
    const { io, printed } = fakeIo([], { fileExists: () => false });
    expect(await runSetup(io, { check: true })).toBe(1);
    expect(printed).toContain("  missing  gh on PATH: Install the GitHub CLI and run gh auth login.");
    expect(printed.at(-1)).toBe("The night cannot start: git on PATH, gh on PATH missing.");
    const named = fakeIo([], { env: { PATH: "/bin", OMEGA_MODEL: "anthropic:x" } });
    expect(await runSetup(named.io, { check: true })).toBe(1);
    expect(named.printed.at(-1)).toContain("Model key set missing");
    expect(named.printed).toContain("  missing  Model key set: Set ANTHROPIC_API_KEY.");
    // Any key used to do; now it must be the model's own.
    const wrongKey = fakeIo([], { env: { PATH: "/bin", OMEGA_MODEL: "anthropic:x", OPENAI_API_KEY: KEY } });
    expect(await runSetup(wrongKey.io, { check: true })).toBe(1);
    const unknown = fakeIo([], { env: { PATH: "/bin", OMEGA_MODEL: "nope:x", OPENAI_API_KEY: KEY } });
    expect(await runSetup(unknown.io, { check: true })).toBe(0);
  });

  it("asks for what is missing, hides the keys, and writes names but never values to the screen", async () => {
    const { io, printed, secrets, files } = fakeIo(["crew/target", "crew_target", "sqp_token_value_1234", "anthropic:claude-x", KEY]);
    expect(await runSetup(io)).toBe(0);
    expect(files.env).toBe(
      `PR_GOALIE_REPO=crew/target\nSONAR_PROJECT_KEY=crew_target\nSONAR_TOKEN=sqp_token_value_1234\nOMEGA_MODEL=anthropic:claude-x\nANTHROPIC_API_KEY=${KEY}\n`,
    );
    expect(secrets).toEqual([
      "SonarQube token, only for a private project (Enter to skip): ",
      "ANTHROPIC_API_KEY, for anthropic:claude-x (Enter to skip): ",
    ]);
    const screen = printed.join("\n");
    expect(screen).not.toContain(KEY);
    expect(screen).not.toContain("sqp_token_value_1234");
    expect(screen).toContain("Wrote PR_GOALIE_REPO, SONAR_PROJECT_KEY, SONAR_TOKEN, OMEGA_MODEL, ANTHROPIC_API_KEY to .env.");
    expect(printed.at(-1)).toBe("The night can start: npm start");
  });

  it("skips what is left empty, writes nothing then, and never asks for what is set", async () => {
    const { io, questions, files } = fakeIo([], {
      envFile: "PR_GOALIE_REPO=crew/target\n",
      env: { PATH: "/bin", SONAR_PROJECT_KEY: "p", SONAR_TOKEN: "t", OMEGA_MODEL: "ollama:llama" },
    });
    expect(await runSetup(io)).toBe(0);
    expect(questions).toEqual([]);
    expect(files.env).toBe("PR_GOALIE_REPO=crew/target\n");
    const empty = fakeIo([]);
    await runSetup(empty.io);
    expect(empty.files.env).toBeNull();
    expect(empty.questions).toHaveLength(3);
  });

  it("asks before replacing a value in .env that cannot be used, and keeps it when told no", async () => {
    const keep = fakeIo(["n"], { envFile: "PR_GOALIE_REPO=nonsense\nOMEGA_MODEL=ollama:x\nSONAR_PROJECT_KEY=p\nSONAR_TOKEN=t\n" });
    await runSetup(keep.io);
    expect(keep.questions[0]).toBe("PR_GOALIE_REPO in .env cannot be used. Replace it? [y/N] ");
    expect(keep.files.env).toContain("PR_GOALIE_REPO=nonsense\n");
    const change = fakeIo(["yes", "crew/target"], { envFile: "PR_GOALIE_REPO=nonsense\nOMEGA_MODEL=ollama:x\nSONAR_PROJECT_KEY=p\nSONAR_TOKEN=t\n" });
    await runSetup(change.io);
    expect(change.files.env).toBe("PR_GOALIE_REPO=crew/target\nOMEGA_MODEL=ollama:x\nSONAR_PROJECT_KEY=p\nSONAR_TOKEN=t\n");
  });

  it("does not offer to fix a value set outside .env, or take an answer it cannot use", async () => {
    const { io, printed, files } = fakeIo(["", "not a model", ""], { env: { PATH: "/bin", PR_GOALIE_REPO: "bad" } });
    await runSetup(io);
    expect(printed).toContain("PR_GOALIE_REPO is set outside .env and cannot be used; change it there.");
    expect(printed).toContain("That cannot be used for OMEGA_MODEL; it is left unset.");
    expect(files.env).toBeNull();
  });

  it("says when it does not know a model's vendor, and adds .env to .gitignore", async () => {
    const { io, printed, files } = fakeIo(["", "", "nope:x"], { gitignore: "node_modules\n" });
    await runSetup(io);
    expect(printed).toContain("The vendor of nope:x is not known here: set its key in .env yourself.");
    expect(files.env).toBe("OMEGA_MODEL=nope:x\n");
    expect(files.gitignore).toBe("node_modules\n.env\n");
    expect(printed).toContain("Added .env to .gitignore.");
  });
});

describe("the setup command", () => {
  it("reads --check and --help, and refuses anything else", async () => {
    expect(parseSetupArgs([])).toEqual({ check: false, help: false });
    expect(parseSetupArgs(["--check"])).toEqual({ check: true, help: false });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await main(["--help"])).toBe(0);
    expect(log.mock.calls[0]?.[0]).toContain("--check");
    expect(await main(["--wat"])).toBe(1);
    expect(error).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
