import { describeModelRoute } from "@future-agi/omega-core";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runSetup } from "./setup.js";

export const USAGE = `Usage: npm run setup [-- --check]

  --check   only report; exit with 1 when the night cannot start
  --help    show this text

Without --check it asks for what is missing and writes it to .env, which the night reads.`;

const readOrNull = (file: string): string | null => (existsSync(file) ? readFileSync(file, "utf8") : null);

export function parseSetupArgs(args: string[]): { check: boolean; help: boolean } {
  const { values } = parseArgs({
    args,
    options: { check: { type: "boolean", default: false }, help: { type: "boolean", default: false } },
  });
  return { check: values.check, help: values.help };
}

/** The terminal. A secret is read without echo: readline is told to write nothing while it is typed. */
function terminal() {
  const output = process.stdout;
  const lines = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  let muted = false;
  const internals = lines as unknown as { _writeToOutput: (text: string) => void };
  internals._writeToOutput = (text) => {
    if (!muted) output.write(text);
  };
  return {
    ask: (question: string) => lines.question(question),
    askSecret: async (question: string) => {
      output.write(question);
      muted = true;
      try {
        return await lines.question("");
      } finally {
        muted = false;
        output.write("\n");
      }
    },
    close: () => lines.close(),
  };
}

export async function main(args: string[]): Promise<number> {
  let options;
  try {
    options = parseSetupArgs(args);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const io = options.check ? undefined : terminal();
  const none = () => Promise.resolve("");
  try {
    return await runSetup(
      {
        env: process.env,
        envFile: readOrNull(".env"),
        gitignore: readOrNull(".gitignore"),
        fileExists: existsSync,
        ask: io?.ask ?? none,
        askSecret: io?.askSecret ?? none,
        print: (line) => console.log(line),
        writeEnvFile: (text) => writeFileSync(".env", text, { mode: 0o600 }),
        writeGitignore: (text) => writeFileSync(".gitignore", text),
        keyGroupsFor: (model) => describeModelRoute(model, { env: {} }).requiredEnv.map((group) => [...group]),
      },
      options,
    );
  } finally {
    io?.close();
  }
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  process.exitCode = await main(process.argv.slice(2));
}
