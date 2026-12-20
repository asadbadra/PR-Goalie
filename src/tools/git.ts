import { spawn } from "node:child_process";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { findProgram } from "./run-program.js";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

const TIMEOUT_MS = 10 * 60_000;

/** Settings that keep the machine's and the target repository's own setup from stopping a night run. */
const FIXED_CONFIG = [
  // A target's hooks, installed by its own `npm install`, are not ours to run.
  "-c", "core.hooksPath=/dev/null",
  // Signing can ask for a passphrase.
  "-c", "commit.gpgSign=false",
];

/** Runs git in `cwd` with nothing to read and no prompts. A non-zero exit is returned, not thrown. */
export function tryGit(
  cwd: string,
  args: readonly string[],
  env: Record<string, string> = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    // A fixed place, not a name looked up through PATH.
    const child = spawn(findProgram("git"), [...FIXED_CONFIG, ...args], {
      cwd,
      env: { ...inheritedEnv(), GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: TIMEOUT_MS,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    // No exit code means it was killed, here by the timeout.
    child.on("close", (code) => resolve({ code: code ?? 124, stdout, stderr }));
  });
}

/** Runs git and returns its output. Throws when git fails. */
export async function git(
  cwd: string,
  args: readonly string[],
  env?: Record<string, string>,
): Promise<string> {
  const { code, stdout, stderr } = await tryGit(cwd, args, env);
  if (code !== 0) {
    throw new Error(`git ${args[0]} failed (exit ${code}): ${stderr.trim() || stdout.trim()}`);
  }
  return stdout.trim();
}

/** File names from a git command that was given `-z`, which leaves unusual names unquoted. */
export async function gitFiles(cwd: string, args: readonly string[]): Promise<string[]> {
  return (await git(cwd, args)).split("\0").filter((name) => name !== "");
}

/** The working folder of a clone as a git tree, leaving the real index alone. Ignored files are left out. */
export async function snapshot(checkout: string): Promise<string> {
  const index = join(checkout, ".git", "goalie-snapshot");
  await copyFile(join(checkout, ".git", "index"), index);
  const env = { GIT_INDEX_FILE: index };
  await git(checkout, ["add", "--all"], env);
  return git(checkout, ["write-tree"], env);
}

/** Git sets these for hooks. Passed on, they would point our commands at another repository. */
function inheritedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[name];
  return env;
}
