import { setTimeout as delay } from "node:timers/promises";

const BASE_URL = "https://sonarcloud.io";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_TRIES = 5;
const FIRST_RETRY_MS = 5_000;
const PAGE_SIZE = 100;
const MAX_ITEMS = 500;

export interface SonarDependencies {
  fetch: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  /** The current time in milliseconds. */
  now?: () => number;
  /** Defaults to SONAR_TOKEN. Without one, requests are anonymous. */
  token?: string;
}

export type AnalysisResult = { status: "analysed"; analysisDate: string } | { status: "timeout" };

export interface GateResult {
  status: "passed" | "failed" | "none";
  failedConditions: { metric: string; actual: string; threshold: string }[];
}

export interface SonarIssue {
  rule: string;
  severity: string;
  file: string;
  /** Null when the issue is about the whole file. */
  line: number | null;
  message: string;
}

export interface SonarHotspot {
  rule: string;
  file: string;
  line: number | null;
  message: string;
  status: string;
}

export interface SonarClient {
  /** Waits until SonarQube has analysed exactly `headSha`, not an older push. */
  waitForAnalysis(
    projectKey: string,
    pr: number,
    headSha: string,
    options?: {
      pollSec?: number;
      timeoutSec?: number;
      /**
       * Whether another commit has the same files as `headSha`. SonarQube keeps naming the earlier
       * commit when a new push changes no file, so an analysis of that one is an analysis of this one.
       */
      sameContent?: (analysedSha: string) => Promise<boolean>;
    },
  ): Promise<AnalysisResult>;
  getGate(projectKey: string, pr: number): Promise<GateResult>;
  /** The pull request's unresolved issues, 500 at most. */
  getIssues(projectKey: string, pr: number): Promise<SonarIssue[]>;
  /** The pull request's security hotspots, 500 at most. */
  getHotspots(projectKey: string, pr: number): Promise<SonarHotspot[]>;
}

type Query = Record<string, string | number>;

interface PullRequestEntry {
  key: string;
  // Both are absent while the first analysis is still running.
  analysisDate?: string;
  commit?: { sha: string };
}

interface GateResponse {
  projectStatus?: {
    status: string;
    conditions?: {
      status: string;
      metricKey: string;
      actualValue?: string;
      errorThreshold?: string;
    }[];
  };
}

interface RawFinding {
  component: string;
  line?: number;
  message: string;
}

const GATE_STATUS: Partial<Record<string, GateResult["status"]>> = {
  OK: "passed",
  // A warning does not fail the gate.
  WARN: "passed",
  ERROR: "failed",
  NONE: "none",
};

export function createSonarClient(dependencies: SonarDependencies): SonarClient {
  const { sleep = delay, now = Date.now, token = process.env.SONAR_TOKEN } = dependencies;

  async function request(url: string): Promise<Response> {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    try {
      return await dependencies.fetch(url, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // The original error is not attached as a cause: it can quote the request's headers.
      const reason = String(error);
      const safe = token ? reason.replaceAll(token, "***") : reason;
      throw new Error(`SonarQube request to ${url} failed: ${safe}`);
    }
  }

  async function getJson<T>(path: string, query: Query): Promise<T> {
    const url = addressOf(path, query);
    // A request that fails on the network, a 429 and a 5xx are all worth another try.
    const attempt = () => request(url).catch((error: unknown) => error as Error);
    const isTemporary = (reply: Response | Error) =>
      reply instanceof Error || reply.status === 429 || reply.status >= 500;
    let response = await attempt();
    for (let tries = 1; isTemporary(response) && tries < MAX_TRIES; tries++) {
      await sleep(FIRST_RETRY_MS * 2 ** (tries - 1));
      response = await attempt();
    }
    if (response instanceof Error) throw response;
    if (!response.ok) {
      throw new Error(`SonarQube request to ${url} failed with status ${response.status}`);
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new Error(
        `SonarQube request to ${url} returned an unreadable body with status ${response.status}`,
      );
    }
  }

  async function getList<T>(path: string, query: Query, field: string): Promise<T[]> {
    const body = await getJson<Record<string, unknown>>(path, query);
    const list = body[field];
    if (!Array.isArray(list)) {
      throw new Error(`SonarQube response from ${addressOf(path, query)} has no ${field} list`);
    }
    return list as T[];
  }

  async function getAllPages<T>(path: string, query: Query, field: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; items.length < MAX_ITEMS; page++) {
      const found = await getList<T>(path, { ...query, ps: PAGE_SIZE, p: page }, field);
      items.push(...found);
      if (found.length < PAGE_SIZE) break;
    }
    return items;
  }

  return {
    async waitForAnalysis(projectKey, pr, headSha, { pollSec = 15, timeoutSec = 600, sameContent } = {}) {
      const deadline = now() + timeoutSec * 1000;
      // Asked once for each commit: the answer cannot change.
      const compared = new Map<string, boolean>();
      const analysedThis = async (sha: string): Promise<boolean> => {
        if (sha === headSha) return true;
        if (sameContent === undefined) return false;
        let same = compared.get(sha);
        if (same === undefined) {
          same = await sameContent(sha).catch(() => false);
          compared.set(sha, same);
        }
        return same;
      };
      for (;;) {
        const entries = await getList<PullRequestEntry>(
          "api/project_pull_requests/list",
          { project: projectKey },
          "pullRequests",
        );
        const entry = entries.find(({ key }) => key === String(pr));
        if (entry?.commit && entry.analysisDate !== undefined && (await analysedThis(entry.commit.sha))) {
          return { status: "analysed", analysisDate: entry.analysisDate };
        }
        const remainingMs = deadline - now();
        if (remainingMs <= 0) return { status: "timeout" };
        await sleep(Math.min(pollSec * 1000, remainingMs));
      }
    },

    async getGate(projectKey, pr) {
      const path = "api/qualitygates/project_status";
      const query = { projectKey, pullRequest: pr };
      const { projectStatus } = await getJson<GateResponse>(path, query);
      const status = GATE_STATUS[projectStatus?.status ?? ""];
      if (status === undefined) {
        throw new Error(
          `SonarQube response from ${addressOf(path, query)} has an unknown gate status: ${projectStatus?.status}`,
        );
      }
      const failedConditions = (projectStatus?.conditions ?? [])
        .filter((condition) => condition.status === "ERROR")
        .map(({ metricKey, actualValue = "", errorThreshold = "" }) => ({
          metric: metricKey,
          actual: actualValue,
          threshold: errorThreshold,
        }));
      return { status, failedConditions };
    },

    async getIssues(projectKey, pr) {
      const issues = await getAllPages<RawFinding & { rule: string; severity: string }>(
        "api/issues/search",
        // Without `resolved`, issues that a later push already fixed are listed too.
        { componentKeys: projectKey, pullRequest: pr, resolved: "false" },
        "issues",
      );
      return issues.map(({ rule, severity, component, line = null, message }) => ({
        rule,
        severity,
        file: filePath(component, projectKey),
        line,
        message,
      }));
    },

    async getHotspots(projectKey, pr) {
      const hotspots = await getAllPages<RawFinding & { ruleKey: string; status: string }>(
        "api/hotspots/search",
        { projectKey, pullRequest: pr },
        "hotspots",
      );
      return hotspots.map(({ ruleKey, component, line = null, message, status }) => ({
        rule: ruleKey,
        file: filePath(component, projectKey),
        line,
        message,
        status,
      }));
    },
  };
}

function addressOf(path: string, query: Query): string {
  const url = new URL(path, BASE_URL);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
  return url.href;
}

// Components look like "<project key>:src/index.ts".
function filePath(component: string, projectKey: string): string {
  const prefix = `${projectKey}:`;
  return component.startsWith(prefix) ? component.slice(prefix.length) : component;
}
