import { tool, type ToolExecutionContext } from "@future-agi/omega-core";
import { Investigation } from "./investigation.js";

const readOnly = { annotations: { readOnly: true } } as const;
const text = { type: "string" } as const;
const line = { type: "integer", minimum: 1 } as const;

const input = (properties: Record<string, typeof text | typeof line>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** The pull request being diagnosed comes with the run, so one set of tools serves every pull request. */
function investigationOf({ runContext }: ToolExecutionContext): Investigation {
  if (!(runContext instanceof Investigation)) throw new Error("There is no checkout to look at.");
  return runContext;
}

/** Named, so that text from the repository never stands alone in the conversation. */
const asData = async (result: Promise<string>) => ({ untrusted_repository_text: await result });

/** What the Diagnoser can do: look, and run a failing check again. */
export const DIAGNOSER_TOOLS = [
  tool<{ path: string; fromLine?: number; toLine?: number }, { untrusted_repository_text: string }>({
    name: "read_file",
    description: "Read a file of the pull request, at most 200 lines a call.",
    inputSchema: input({ path: text, fromLine: line, toLine: line }, ["path"]),
    ...readOnly,
    execute: ({ path, fromLine, toLine }, context) =>
      asData(investigationOf(context).readFile(path, fromLine, toLine)),
  }),
  tool<{ text: string }, { untrusted_repository_text: string }>({
    name: "search_code",
    description: "Find a fixed text in the tracked files, at most 50 matches.",
    inputSchema: input({ text }, ["text"]),
    ...readOnly,
    execute: ({ text: wanted }, context) => asData(investigationOf(context).searchCode(wanted)),
  }),
  tool<{ folder: string }, { untrusted_repository_text: string }>({
    name: "list_files",
    description: 'List the tracked files in a folder. Use "." for the whole repository.',
    inputSchema: input({ folder: text }, ["folder"]),
    ...readOnly,
    execute: ({ folder }, context) => asData(investigationOf(context).listFiles(folder)),
  }),
  tool<{ path?: string }, { untrusted_repository_text: string }>({
    name: "show_diff",
    description: "Show what the pull request changes in one file, or without a path the list of files.",
    inputSchema: input({ path: text }, []),
    ...readOnly,
    execute: ({ path }, context) => asData(investigationOf(context).showDiff(path)),
  }),
  tool<{ name: string }, { untrusted_repository_text: string }>({
    name: "rerun_check",
    description:
      "Run one failing check again, once per check and twice in all. Passing now means it is flaky.",
    inputSchema: input({ name: text }, ["name"]),
    execute: ({ name }, context) => asData(investigationOf(context).rerunCheck(name)),
  }),
  tool<Record<string, never>, { untrusted_repository_text: string }>({
    name: "recall_lessons",
    description: "What the crew learned from earlier repairs of the same failure. It can be wrong.",
    inputSchema: input({}, []),
    ...readOnly,
    execute: (_input, context) => asData(investigationOf(context).recallLessons()),
  }),
];
