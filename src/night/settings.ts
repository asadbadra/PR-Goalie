import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const TIRION_MODES = ["real", "fake", "off"] as const;
export type TirionMode = (typeof TIRION_MODES)[number];

export interface Limits {
  tirionRunsPerHour: number;
  tirionRunsPerNight: number;
  modelCalls: number;
}

export interface Settings {
  /** The target, as "owner/name". The only repository the crew writes to. */
  repo: string;
  /** Where the clones go. */
  workdir: string;
  hours: number;
  maxPrs?: number;
  tirion: TirionMode;
  /** The target's project on SonarQube Cloud, or null to skip the gate steps. */
  projectKey: string | null;
  limits: Limits;
  /** How many more times a failing check runs before it is diagnosed. 0 runs none. */
  checkReruns: number;
}

export type Env = Record<string, string | undefined>;

export const USAGE = `Usage: npm run night -- --repo <owner/name> [--workdir <folder>] [options]

  --repo <owner/name>     the repository to work on, and the only one written to (default: PR_GOALIE_REPO)
  --workdir <folder>      where the crew keeps its clones (default: ~/pr-goalie-work/<owner>-<name>)
  --hours <n>             how long the night lasts (default 6)
  --max-prs <n>           work on the n oldest open pull requests only
  --tirion real|fake|off  real repairs (default), a stand-in that changes nothing, or no repairs
  --help                  show this text

Settings from the environment:
  PR_GOALIE_REPO              the repository, when --repo is not given
  SONAR_PROJECT_KEY           the repository's project on SonarQube Cloud; without it the gate is skipped
  SONAR_TOKEN                 needed only when that project is private
  OMEGA_MODEL                 the agents' model, as vendor:model, with that vendor's key
  MAX_TIRION_RUNS_PER_HOUR    default 4
  MAX_TIRION_RUNS_PER_NIGHT   default 20
  MAX_MODEL_CALLS             default 1500
  CHECK_RERUNS                how often a failing check runs again (default 2, 0 for never)`;

/** Reads the settings of a night, or returns "help". Throws when one is missing or cannot be used. */
export function parseSettings(args: string[], env: Env): Settings | "help" {
  const { values } = parseArgs({
    args,
    options: {
      repo: { type: "string" },
      workdir: { type: "string" },
      hours: { type: "string", default: "6" },
      "max-prs": { type: "string" },
      tirion: { type: "string", default: "real" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) return "help";
  const repo = values.repo ?? env.PR_GOALIE_REPO?.trim();
  if (!repo) throw new Error("--repo is required (or PR_GOALIE_REPO, which npm run setup writes)");
  if (!isRepoName(repo)) throw new Error(`"${repo}" is not an owner/name`);
  const workdir = values.workdir ?? defaultWorkdir(repo);
  const tirion = TIRION_MODES.find((mode) => mode === values.tirion);
  if (tirion === undefined) throw new Error("--tirion must be real, fake or off");
  const hours = Number(values.hours);
  if (!/^\d+(\.\d+)?$/.test(values.hours) || hours <= 0) {
    throw new Error("--hours must be a number above 0");
  }
  const projectKey = env.SONAR_PROJECT_KEY?.trim() || null;

  return {
    repo,
    workdir: resolve(workdir),
    hours,
    ...(values["max-prs"] !== undefined && { maxPrs: countOf("--max-prs", values["max-prs"]) }),
    tirion,
    projectKey,
    limits: {
      tirionRunsPerHour: countOf("MAX_TIRION_RUNS_PER_HOUR", env.MAX_TIRION_RUNS_PER_HOUR || "4"),
      tirionRunsPerNight: countOf("MAX_TIRION_RUNS_PER_NIGHT", env.MAX_TIRION_RUNS_PER_NIGHT || "20"),
      modelCalls: countOf("MAX_MODEL_CALLS", env.MAX_MODEL_CALLS || "1500"),
    },
    checkReruns: rerunsOf(env.CHECK_RERUNS || "2"),
  };
}

export const isRepoName = (text: string): boolean => /^[\w.-]+\/[\w.-]+$/.test(text);

/** Outside this repository, one folder for each target. */
export function defaultWorkdir(repo: string, home = homedir()): string {
  return join(home, "pr-goalie-work", repo.replace("/", "-"));
}

function rerunsOf(text: string): number {
  if (!/^\d$/.test(text)) throw new Error("CHECK_RERUNS must be a whole number from 0 to 9");
  return Number(text);
}

function countOf(name: string, text: string): number {
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`${name} must be a whole number above 0`);
  return Number(text);
}
