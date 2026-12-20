import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { commandEnv } from "./run-command.js";

/** The tracked files that differ from the last commit, as paths from the repository's root. */
export async function changedFiles(repoPath: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    "/usr/bin/git",
    // -z keeps unusual file names unquoted; --no-renames gives every entry exactly one path.
    ["status", "--porcelain", "-z", "--untracked-files=no", "--no-renames"],
    // A repository's git settings can name programs to run, so git gets no secrets either.
    { cwd: repoPath, env: commandEnv(), maxBuffer: 64 * 1024 * 1024 },
  );
  // Each entry is two status letters, a space and the path.
  return stdout
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(3));
}
