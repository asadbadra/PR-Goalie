import { git } from "./git.js";
import type { GhRunner } from "./github.js";

export interface PushRequest {
  /** The repository to push to, as "owner/name". */
  repo: string;
  branch: string;
  sha: string;
  checkout: string;
}
export type Push = (request: PushRequest) => Promise<void>;

const CREW_BRANCH = /^nightshift\/[\w-]+$/;

/**
 * The crew's only way to push: to `repo`, and there only to `nightshift/*`. Anything else is refused
 * before git is called. The branch is replaced, because every sync starts again from the PR's head.
 */
export function createPush(repo: string, url: string, runGit: typeof git = git): Push {
  return async (request) => {
    const { branch, sha, checkout } = request;
    if (request.repo !== repo) {
      throw new Error(`Refused to push to ${request.repo}: this night works on ${repo} only.`);
    }
    if (!CREW_BRANCH.test(branch)) {
      throw new Error(`Refused to push to ${branch}: the crew pushes to nightshift/* only.`);
    }
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`Refused to push ${sha}: not a commit.`);
    await runGit(checkout, ["push", "--quiet", url, `+${sha}:refs/heads/${branch}`]);
  };
}

const ALLOWED_WRITES: [string, RegExp][] = [
  ["POST", /^issues\/\d+\/comments$/],
  ["PATCH", /^issues\/comments\/\d+$/],
  ["POST", /^issues\/\d+\/labels$/],
  ["DELETE", /^issues\/\d+\/labels\/nightshift%3A[\w-]+$/],
  ["POST", /^pulls$/],
];
const PULL = /^pulls\/\d+$/;
// With any of these, gh sends a change even though no method is named.
const SENDS_FIELDS = /^(?:-[fFX]|--(?:field|raw-field|input|method))/;

/** Lets through only the `gh` calls the crew needs, and only on `repo`. No merging, no closing. */
export function guardGh(repo: string, run: GhRunner): GhRunner {
  return async (args, input) => {
    if (!isAllowed(repo, args, input)) {
      throw new Error(`Refused to run gh ${args.slice(0, 5).join(" ")}`);
    }
    return run(args, input);
  };
}

function isAllowed(repo: string, args: string[], input: string | undefined): boolean {
  const command = args.slice(0, 2).join(" ");
  if (command === "pr list" || command === "label create") {
    return args[args.indexOf("--repo") + 1] === repo;
  }
  const prefix = `repos/${repo}/`;
  const path = args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
  if (args[0] !== "api" || path === undefined) return false;
  if (args[1] !== "--method") return !args.some((arg) => SENDS_FIELDS.test(arg));
  const method = args[2];
  if (method === "PATCH" && PULL.test(path)) return changesOnlyText(input);
  return ALLOWED_WRITES.some(([allowed, shape]) => allowed === method && shape.test(path));
}

/** A pull request is closed, or pointed at another branch, through the same address as a new title. */
function changesOnlyText(input = ""): boolean {
  const fields = Object.keys(JSON.parse(input) as object);
  return fields.every((field) => field === "title" || field === "body");
}
