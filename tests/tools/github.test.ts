import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createGitHub, findGh } from "../../src/tools/github.js";
import { makeRepo } from "../scout/fixture.js";

const REPO = "owner/name";

interface Call {
  command: string;
  input?: unknown;
}

/**
 * A GitHub whose `gh` answers from `replies`, keyed by the start of the command line.
 * A command without a reply fails the test.
 */
function setup(replies: Record<string, unknown>) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const notes: string[] = [];
  const github = createGitHub(async (args, input) => {
    const command = args.join(" ");
    calls.push(input === undefined ? { command } : { command, input: JSON.parse(input) });
    const key = Object.keys(replies).find((start) => command.startsWith(start));
    if (key === undefined) throw new Error(`unexpected command: gh ${command}`);
    const reply = replies[key];
    if (reply instanceof Error) throw reply;
    return typeof reply === "string" ? reply : JSON.stringify(reply);
  }, {
    wait: async (seconds) => {
      waits.push(seconds);
    },
    note: (message) => notes.push(message),
  });
  /** The calls that change something on GitHub. */
  const writes = () => calls.filter(({ command }) => /--method|label create/.test(command));
  return { github, calls, writes, waits, notes };
}

/** A GitHub whose `gh` fails `failures` times with a momentary error, then answers `reply`. */
function momentary(failures: number, reply: unknown, message = "ECONNRESET") {
  let count = 0;
  const waits: number[] = [];
  const notes: string[] = [];
  const github = createGitHub(
    async () => {
      count += 1;
      if (count <= failures) throw new Error(message);
      return JSON.stringify(reply);
    },
    { wait: async (seconds) => void waits.push(seconds), note: (text) => notes.push(text) },
  );
  return { github, waits, notes, attempts: () => count };
}

describe("listOpenPrs", () => {
  it("leaves out the crew's own repair pull requests", async () => {
    const raw = (number: number, headRefName: string) => ({
      number,
      title: `PR ${number}`,
      headRefName,
      headRefOid: `sha${number}`,
      baseRefName: "main",
      createdAt: "2026-12-01T00:00:00Z",
    });
    const { github } = setup({
      "pr list --repo owner/name --state open": [
        raw(1, "feat/a"),
        raw(2, "nightshift/pr-1"),
        raw(3, "fix/nightshift/b"),
      ],
    });
    expect(await github.listOpenPrs(REPO)).toEqual([
      {
        number: 1,
        title: "PR 1",
        headBranch: "feat/a",
        headSha: "sha1",
        baseBranch: "main",
        createdAt: "2026-12-01T00:00:00Z",
      },
      {
        number: 3,
        title: "PR 3",
        headBranch: "fix/nightshift/b",
        headSha: "sha3",
        baseBranch: "main",
        createdAt: "2026-12-01T00:00:00Z",
      },
    ]);
  });
});

it("reads the commit of the default branch", async () => {
  const { github } = setup({ "api repos/owner/name/commits/HEAD": { sha: "abc" } });
  expect(await github.getMainSha(REPO)).toBe("abc");
});

describe("upsertComment", () => {
  const list = "api --paginate --slurp repos/owner/name/issues/7/comments";
  const marked = "<!-- pr-goalie:verdict -->\nAll good";

  it("creates the comment the first time", async () => {
    const { github, writes } = setup({
      [list]: [
        [
          { id: 1, body: "hello" },
          { id: 2, body: "> <!-- pr-goalie:verdict -->\n> quoted" },
          { id: 3, body: "<!-- pr-goalie:other -->\nanother comment of the crew" },
        ],
      ],
      "api --method POST": { id: 4 },
    });
    await github.upsertComment(REPO, 7, "verdict", "All good");
    expect(writes()).toEqual([
      {
        command: "api --method POST repos/owner/name/issues/7/comments --input -",
        input: { body: marked },
      },
    ]);
  });

  it("edits the existing comment the second time, even on a later page", async () => {
    const { github, writes } = setup({
      [list]: [[{ id: 1, body: "hello" }], [{ id: 9, body: "<!-- pr-goalie:verdict -->\nOld" }]],
      "api --method PATCH": { id: 9 },
    });
    await github.upsertComment(REPO, 7, "verdict", "All good");
    expect(writes()).toEqual([
      {
        command: "api --method PATCH repos/owner/name/issues/comments/9 --input -",
        input: { body: marked },
      },
    ]);
  });
});

describe("setVerdictLabel", () => {
  const prLabels = "api --paginate --slurp repos/owner/name/issues/7/labels";
  const repoLabels = "api --paginate --slurp repos/owner/name/labels";
  const add = {
    command: "api --method POST repos/owner/name/issues/7/labels --input -",
    input: { labels: ["nightshift:ready"] },
  };

  it("replaces a different crew label and keeps other labels", async () => {
    const { github, writes } = setup({
      [prLabels]: [[{ name: "bug" }, { name: "nightshift:needs-human" }]],
      [repoLabels]: [[{ name: "nightshift:ready" }]],
      "api --method": "[]",
    });
    await github.setVerdictLabel(REPO, 7, "ready");
    expect(writes()).toEqual([
      add,
      {
        command:
          "api --method DELETE repos/owner/name/issues/7/labels/nightshift%3Aneeds-human",
      },
    ]);
  });

  it("adds the label to a pull request that has no crew label", async () => {
    const { github, writes } = setup({
      [prLabels]: [[]],
      [repoLabels]: [[{ name: "nightshift:ready" }]],
      "api --method": "[]",
    });
    await github.setVerdictLabel(REPO, 7, "ready");
    expect(writes()).toEqual([add]);
  });

  it("creates the label when the repository does not have it", async () => {
    const { github, writes } = setup({
      [prLabels]: [[]],
      [repoLabels]: [[{ name: "bug" }]],
      "label create": "",
      "api --method": "[]",
    });
    await github.setVerdictLabel(REPO, 7, "ready");
    expect(writes()).toHaveLength(2);
    expect(writes()[0]?.command).toMatch(/^label create nightshift:ready --repo owner\/name /);
    expect(writes()[1]).toEqual(add);
  });

  it("changes nothing when the label is already right", async () => {
    const { github, writes } = setup({ [prLabels]: [[{ name: "nightshift:ready" }]] });
    await github.setVerdictLabel(REPO, 7, "ready");
    expect(writes()).toEqual([]);
  });
});

describe("openOrUpdateRepairPr", () => {
  const repair = { branch: "nightshift/pr-7", base: "main", title: "Repair", body: "Fixed lint" };
  const list = "pr list --repo owner/name --state open --head nightshift/pr-7";

  it("opens a draft the first time", async () => {
    const { github, writes } = setup({
      // A fork's branch of the same name is not the crew's.
      [list]: [{ number: 5, isCrossRepository: true }],
      "api --method POST": { number: 31 },
    });
    expect(await github.openOrUpdateRepairPr(REPO, repair)).toBe(31);
    expect(writes()).toEqual([
      {
        command: "api --method POST repos/owner/name/pulls --input -",
        input: {
          title: "Repair",
          body: "Fixed lint",
          head: "nightshift/pr-7",
          base: "main",
          draft: true,
        },
      },
    ]);
  });

  it("updates the open one the second time", async () => {
    const { github, writes } = setup({
      [list]: [{ number: 31, isCrossRepository: false }],
      "api --method PATCH": { number: 31 },
    });
    expect(await github.openOrUpdateRepairPr(REPO, repair)).toBe(31);
    expect(writes()).toEqual([
      {
        command: "api --method PATCH repos/owner/name/pulls/31 --input -",
        input: { title: "Repair", body: "Fixed lint" },
      },
    ]);
  });
});

it("finds gh in the first fixed place that has it", async () => {
  const folder = await makeRepo({ gh: "" });
  const missing = join(folder, "missing", "gh");
  expect(findGh([missing, join(folder, "gh")])).toBe(join(folder, "gh"));
  expect(() => findGh([missing])).toThrow(`gh is not installed in any of ${missing}`);
});

describe("failures", () => {
  it.each([
    ["text", "not json", "gh did not return JSON: not json"],
    ["no output", "", "gh did not return JSON"],
    ["an object instead of a list", { message: "Not Found" }, "gh did not return a list"],
    ["a list of something else", [1], "gh did not return an object"],
    ["a missing number", [{ title: "a" }], "gh returned no number for number"],
    ["a missing title", [{ number: 1 }], "gh returned no text for title"],
  ])("reports %s from gh as an error", async (_name, reply, message) => {
    const { github } = setup({ "pr list": reply });
    await expect(github.listOpenPrs(REPO)).rejects.toThrow(
      `Could not list open pull requests of owner/name: ${message}`,
    );
  });

  it("rejects a paginated response that is not a list of pages", async () => {
    const { github } = setup({ "api --paginate": {} });
    await expect(github.upsertComment(REPO, 7, "verdict", "x")).rejects.toThrow(
      "Could not write the verdict comment on owner/name#7: gh did not return a list of pages",
    );
  });

  it("names the operation and the pull request when gh itself fails", async () => {
    const { github, waits } = setup({ api: new Error("HTTP 502") });
    await expect(github.setVerdictLabel(REPO, 7, "ready")).rejects.toThrow(
      "Could not set the ready label on owner/name#7: HTTP 502",
    );
    expect(waits).toEqual([10, 30, 90]);
  });

  it("names the operation at once when the error is not a momentary one", async () => {
    const { github, waits, notes, calls } = setup({ api: new Error("HTTP 404 Not Found") });
    await expect(github.setVerdictLabel(REPO, 7, "ready")).rejects.toThrow("Could not set the ready label");
    expect(waits).toEqual([]);
    expect(notes).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("tries a momentary failure again after 10, 30 and 90 seconds, logging each, and then succeeds", async () => {
    const { github, waits, notes } = momentary(3, { sha: "abc" });
    expect(await github.getMainSha(REPO)).toBe("abc");
    expect(waits).toEqual([10, 30, 90]);
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain("trying again in 10 s, retry 1 of 3");
    expect(notes[2]).toContain("trying again in 90 s, retry 3 of 3");
  });

  it("gives up after the third retry, naming the operation", async () => {
    const { github, waits, attempts } = momentary(4, { sha: "abc" });
    await expect(github.getMainSha(REPO)).rejects.toThrow("Could not read the main commit of owner/name: ECONNRESET");
    expect(waits).toEqual([10, 30, 90]);
    expect(attempts()).toBe(4);
  });

  it.each(["HTTP 503", "read tcp: i/o timeout", "dial tcp: lookup api.github.com: EAI_AGAIN", "could not resolve host: github.com"])(
    "counts %j as momentary",
    async (message) => {
      const { github, waits } = momentary(1, { sha: "abc" }, message);
      await github.getMainSha(REPO);
      expect(waits).toEqual([10]);
    },
  );

  it("reads the tree of a commit", async () => {
    const { github, calls } = setup({ "api repos/owner/name/git/commits/abc": { tree: { sha: "tree1" } } });
    expect(await github.getTreeSha(REPO, "abc")).toBe("tree1");
    expect(calls).toHaveLength(1);
  });
});
