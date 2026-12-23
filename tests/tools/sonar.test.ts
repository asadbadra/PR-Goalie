import { afterEach, describe, expect, it, vi } from "vitest";
import { createSonarClient } from "../../src/tools/sonar.js";

const PROJECT = "owner_repo";
const HEAD = "aaa111";

type Reply = { status?: number; body?: unknown } | Error;

afterEach(() => vi.unstubAllEnvs());

/** A client whose requests get the given replies in turn, the last one repeating. */
function setup(replies: Reply[], token = "") {
  const requests: { url: URL; authorization: string | null }[] = [];
  const sleeps: number[] = [];
  let time = 0;
  const client = createSonarClient({
    fetch: async (input, init) => {
      const reply = replies[Math.min(requests.length, replies.length - 1)];
      requests.push({
        url: new URL(String(input)),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      if (reply instanceof Error) throw reply;
      return Response.json(reply?.body ?? {}, { status: reply?.status ?? 200 });
    },
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
    now: () => time,
    token,
  });
  return { client, requests, sleeps };
}

function analyses(...entries: { key: string; sha?: string }[]): Reply {
  return {
    body: {
      pullRequests: entries.map(({ key, sha }) =>
        sha === undefined ? { key } : { key, analysisDate: `date-${sha}`, commit: { sha } },
      ),
    },
  };
}

async function messageOf(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
}

describe("waitForAnalysis", () => {
  it("returns once the analysis appears on the third poll", async () => {
    const { client, requests, sleeps } = setup([
      analyses({ key: "8", sha: HEAD }),
      analyses({ key: "7" }),
      analyses({ key: "7", sha: HEAD }),
    ]);
    expect(await client.waitForAnalysis(PROJECT, 7, HEAD)).toEqual({
      status: "analysed",
      analysisDate: `date-${HEAD}`,
    });
    expect(sleeps).toEqual([15_000, 15_000]);
    expect(requests[0]?.url.href).toBe(
      "https://sonarcloud.io/api/project_pull_requests/list?project=owner_repo",
    );
  });

  it("does not accept the analysis of an older commit", async () => {
    const { client, requests } = setup([
      analyses({ key: "7", sha: "old" }),
      analyses({ key: "7", sha: HEAD }),
    ]);
    expect(await client.waitForAnalysis(PROJECT, 7, HEAD)).toMatchObject({ status: "analysed" });
    expect(requests).toHaveLength(2);
  });

  it("accepts the analysis of another commit with the same tree", async () => {
    const { client, requests } = setup([analyses({ key: "7", sha: "old" })]);
    const sameContent = vi.fn(async () => true);
    expect(await client.waitForAnalysis(PROJECT, 7, HEAD, { sameContent })).toMatchObject({ status: "analysed" });
    expect(sameContent).toHaveBeenCalledWith("old");
    expect(requests).toHaveLength(1);
  });

  it("does not accept another commit with a different tree", async () => {
    const { client } = setup([analyses({ key: "7", sha: "old" })]);
    const result = await client.waitForAnalysis(PROJECT, 7, HEAD, { pollSec: 20, timeoutSec: 50, sameContent: async () => false });
    expect(result).toEqual({ status: "timeout" });
  });

  it("counts a comparison that fails as a different tree", async () => {
    const { client } = setup([analyses({ key: "7", sha: "old" })]);
    const result = await client.waitForAnalysis(PROJECT, 7, HEAD, {
      pollSec: 20,
      timeoutSec: 50,
      sameContent: async () => {
        throw new Error("HTTP 404");
      },
    });
    expect(result).toEqual({ status: "timeout" });
  });

  it("asks for the comparison once for each commit", async () => {
    const { client } = setup([
      analyses({ key: "7", sha: "old" }),
      analyses({ key: "7", sha: "old" }),
      analyses({ key: "7", sha: "newer" }),
      analyses({ key: "7", sha: "newer" }),
    ]);
    const asked: string[] = [];
    const result = await client.waitForAnalysis(PROJECT, 7, HEAD, {
      pollSec: 20,
      timeoutSec: 70,
      sameContent: async (sha) => {
        asked.push(sha);
        return false;
      },
    });
    expect(result).toEqual({ status: "timeout" });
    expect(asked).toEqual(["old", "newer"]);
  });

  it("does not compare when the analysis names the commit itself", async () => {
    const { client } = setup([analyses({ key: "7", sha: HEAD })]);
    const sameContent = vi.fn(async () => false);
    await client.waitForAnalysis(PROJECT, 7, HEAD, { sameContent });
    expect(sameContent).not.toHaveBeenCalled();
  });

  it("returns a timeout, without sleeping past it", async () => {
    const { client, sleeps } = setup([analyses({ key: "7", sha: "old" })]);
    const result = await client.waitForAnalysis(PROJECT, 7, HEAD, { pollSec: 20, timeoutSec: 50 });
    expect(result).toEqual({ status: "timeout" });
    expect(sleeps).toEqual([20_000, 20_000, 10_000]);
  });

  it("rejects a response without the expected list", async () => {
    const { client } = setup([{ body: {} }]);
    expect(await messageOf(client.waitForAnalysis(PROJECT, 7, HEAD))).toContain(
      "has no pullRequests list",
    );
  });
});

describe("getGate", () => {
  const passing = {
    status: "OK",
    metricKey: "new_security_rating",
    actualValue: "1",
    errorThreshold: "1",
  };

  it("reads a passed gate", async () => {
    const { client, requests } = setup([
      { body: { projectStatus: { status: "OK", conditions: [passing] } } },
    ]);
    expect(await client.getGate(PROJECT, 7)).toEqual({ status: "passed", failedConditions: [] });
    expect(requests[0]?.url.href).toBe(
      "https://sonarcloud.io/api/qualitygates/project_status?projectKey=owner_repo&pullRequest=7",
    );
  });

  it("lists only the failed conditions of a failed gate", async () => {
    const failed = (metricKey: string, actualValue: string, errorThreshold: string) => ({
      status: "ERROR",
      metricKey,
      actualValue,
      errorThreshold,
    });
    const conditions = [failed("new_coverage", "42", "80"), passing, failed("new_bugs", "2", "0")];
    const { client } = setup([{ body: { projectStatus: { status: "ERROR", conditions } } }]);
    expect(await client.getGate(PROJECT, 7)).toEqual({
      status: "failed",
      failedConditions: [
        { metric: "new_coverage", actual: "42", threshold: "80" },
        { metric: "new_bugs", actual: "2", threshold: "0" },
      ],
    });
  });

  it("reads a project with no gate result", async () => {
    const { client } = setup([{ body: { projectStatus: { status: "NONE", conditions: [] } } }]);
    expect(await client.getGate(PROJECT, 7)).toEqual({ status: "none", failedConditions: [] });
  });

  it("counts a gate with only warnings as passed", async () => {
    const { client } = setup([{ body: { projectStatus: { status: "WARN", conditions: [] } } }]);
    expect(await client.getGate(PROJECT, 7)).toEqual({ status: "passed", failedConditions: [] });
  });

  it("rejects a gate status it does not know", async () => {
    const { client } = setup([{ body: { projectStatus: { status: "MAYBE" } } }]);
    expect(await messageOf(client.getGate(PROJECT, 7))).toContain("unknown gate status: MAYBE");
  });
});

describe("getIssues", () => {
  const raw = (line?: number) => ({
    rule: "typescript:S1",
    severity: "MAJOR",
    component: `${PROJECT}:src/a.ts`,
    line,
    message: "Fix it",
  });
  const pageOf = (length: number): Reply => ({
    body: { issues: Array.from({ length }, (_, index) => raw(index + 1)) },
  });

  it("collects issues across two pages", async () => {
    const { client, requests } = setup([pageOf(100), { body: { issues: [raw()] } }]);
    const issues = await client.getIssues(PROJECT, 7);

    const issue = { rule: "typescript:S1", severity: "MAJOR", file: "src/a.ts", message: "Fix it" };
    expect(issues).toHaveLength(101);
    expect(issues[0]).toEqual({ ...issue, line: 1 });
    expect(issues[100]).toEqual({ ...issue, line: null });
    expect(requests.map(({ url }) => url.searchParams.get("p"))).toEqual(["1", "2"]);
    expect(requests[0]?.url.pathname).toBe("/api/issues/search");
    expect(requests[0]?.url.searchParams.get("componentKeys")).toBe(PROJECT);
    expect(requests[0]?.url.searchParams.get("pullRequest")).toBe("7");
  });

  it("stops at 500 issues", async () => {
    const { client, requests } = setup([pageOf(100)]);
    expect(await client.getIssues(PROJECT, 7)).toHaveLength(500);
    expect(requests).toHaveLength(5);
  });
});

it("reads hotspots", async () => {
  const hotspot = { line: 3, message: "Check this", status: "TO_REVIEW" };
  const { client, requests } = setup([
    {
      body: {
        hotspots: [{ ...hotspot, ruleKey: "typescript:S2", component: `${PROJECT}:src/b.ts` }],
      },
    },
  ]);
  expect(await client.getHotspots(PROJECT, 7)).toEqual([
    { ...hotspot, rule: "typescript:S2", file: "src/b.ts" },
  ]);
  expect(requests[0]?.url.pathname).toBe("/api/hotspots/search");
});

describe("requests", () => {
  const gate: Reply = { body: { projectStatus: { status: "OK" } } };

  it("retries a 429", async () => {
    const { client, sleeps } = setup([{ status: 429 }, gate]);
    expect(await client.getGate(PROJECT, 7)).toMatchObject({ status: "passed" });
    expect(sleeps).toEqual([5_000]);
  });

  it("retries a request that failed on the network, and a 503", async () => {
    const { client, sleeps } = setup([new TypeError("fetch failed"), { status: 503 }, gate]);
    expect(await client.getGate(PROJECT, 7)).toMatchObject({ status: "passed" });
    expect(sleeps).toEqual([5_000, 10_000]);
  });

  it("gives up after five failed requests", async () => {
    const { client, requests } = setup([new TypeError("fetch failed")]);
    expect(await messageOf(client.getGate(PROJECT, 7))).toMatch(/failed: TypeError: fetch failed/);
    expect(requests).toHaveLength(5);
  });

  it("gives up after five 429s, doubling the wait each time", async () => {
    const { client, requests, sleeps } = setup([{ status: 429 }]);
    expect(await messageOf(client.getGate(PROJECT, 7))).toMatch(
      /https:\/\/sonarcloud\.io\/api\/qualitygates\S+ failed with status 429/,
    );
    expect(requests).toHaveLength(5);
    expect(sleeps).toEqual([5_000, 10_000, 20_000, 40_000]);
  });

  it("sends the token from SONAR_TOKEN when it is set, and none when it is not", async () => {
    const sent: (string | null)[] = [];
    const readGate = () =>
      createSonarClient({
        fetch: async (_input, init) => {
          sent.push(new Headers(init?.headers).get("authorization"));
          return Response.json({ projectStatus: { status: "OK" } });
        },
      }).getGate(PROJECT, 7);

    vi.stubEnv("SONAR_TOKEN", "from-env");
    await readGate();
    vi.stubEnv("SONAR_TOKEN", undefined);
    await readGate();
    expect(sent).toEqual(["Bearer from-env", null]);
  });

  it.each([
    ["a failed response", { status: 500 }, "status 500"],
    ["a network error", new TypeError("bad header Bearer s3cret"), "bad header Bearer ***"],
  ])("names the address but never the token after %s", async (_name, reply, expected) => {
    const { client, requests } = setup([reply], "s3cret");
    const message = await messageOf(client.getGate(PROJECT, 7));
    expect(requests[0]?.authorization).toBe("Bearer s3cret");
    expect(message).toContain("https://sonarcloud.io/api/qualitygates/project_status");
    expect(message).toContain(expected);
    expect(message).not.toContain("s3cret");
  });

  it("rejects a body that is not JSON", async () => {
    const client = createSonarClient({ fetch: async () => new Response("<html>"), token: "" });
    expect(await messageOf(client.getGate(PROJECT, 7))).toContain("unreadable body");
  });
});
