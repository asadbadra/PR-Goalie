import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export interface RunOptions {
  /** Given to the program on standard input. */
  input?: string;
  /** Added to the current environment. */
  env?: Record<string, string>;
}

/** Runs a program and returns its standard output. Rejects when it fails. */
export type ProgramRunner = (
  program: "git" | "gh",
  args: string[],
  options?: RunOptions,
) => Promise<string>;

const TIMEOUT_MS = 10 * 60 * 1000;

// Fixed places, not PATH: a writable folder on PATH could hold another program of the same name,
// which would then run with the crew's GitHub token.
const PROGRAM_FOLDERS = ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];

export function findProgram(program: string, folders = PROGRAM_FOLDERS): string {
  const found = folders.map((folder) => join(folder, program)).find((path) => existsSync(path));
  if (found === undefined) {
    throw new Error(`${program} is not installed in any of ${folders.join(", ")}`);
  }
  return found;
}

export const runProgram: ProgramRunner = (program, args, { input = "", env = {} } = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      findProgram(program),
      args,
      {
        timeout: TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        // Fail instead of asking for a password or an answer.
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", ...env },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    // If the program exits without reading its input, the callback above reports why.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
