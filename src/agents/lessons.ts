import { stripVTControlCharacters } from "node:util";
import { FileMemoryStore, type MemoryRecord } from "@future-agi/omega-memory";
import type { Redact } from "../tools/redact.js";
import { limitText } from "./ask.js";

/** Something the crew learned from a repair. It is a model's text: a hint, never a rule. */
export interface Lesson {
  /** The pull request it came from. */
  pr: number;
  text: string;
}

/** One thing that was wrong: a check by its name or a SonarQube rule, and what it said. */
export interface Trigger {
  name: string;
  error: string;
}

export interface NewLesson {
  pr: number;
  /** The same for the same version of the pull request, so that a repeated step stores it once. */
  key: string;
  triggers: Trigger[];
  text: string;
}

export interface LessonBook {
  /** Up to three lessons about the same checks or rules, the closest first. */
  recall(triggers: Trigger[]): Promise<Lesson[]>;
  /** Returns the lesson as it was stored, or undefined when it was stored before. */
  store(lesson: NewLesson): Promise<Lesson | undefined>;
  storedTonight(): Promise<Lesson[]>;
}

export interface LessonBookOptions {
  file: string;
  repo: string;
  /** The night's folder name. */
  night: string;
  redact: Redact;
}

const MAX_LESSON_CHARS = 500;
const MAX_RECALLED = 3;
const MAX_TRIGGERS = 5;
const SCOPE = "workspace";

/** The crew's memory of one repository, in Omega's file store. */
export function openLessons({ file, repo, night, redact }: LessonBookOptions): LessonBook {
  // Omega's own write gate stays on: it refuses a secret the redactor did not know.
  const store = new FileMemoryStore(file, { encryption: false, readLog: false });
  const all = () => store.list(SCOPE);

  return {
    async recall(triggers) {
      const found = new Map<string, MemoryRecord>();
      const add = (record: MemoryRecord) => void found.set(record.id, record);
      for (const { name, error } of triggers.slice(0, MAX_TRIGGERS)) {
        const results = await store.search({
          text: `${name} ${error}`,
          tags: [name],
          scopes: [SCOPE],
          workspaceId: repo,
          limit: MAX_RECALLED,
        });
        results.forEach(({ record }) => add(record));
      }
      // The search needs a word in common. The same check or rule is enough of a match.
      const names = new Set(triggers.map(({ name }) => name));
      const sameName = (await all()).filter(({ tags }) => tags.some((tag) => names.has(tag)));
      sameName.reverse().forEach((record) => {
        if (!found.has(record.id)) add(record);
      });
      return [...found.values()].slice(0, MAX_RECALLED).map(asLesson);
    },

    async store({ pr, key, triggers, text }) {
      if ((await all()).some(({ metadata }) => metadata?.key === key)) return undefined;
      const used = triggers.slice(0, MAX_TRIGGERS);
      const about = used.map(({ name, error }) => (error === "" ? name : `${name} (${error})`));
      const record = await store.put({
        scope: SCOPE,
        kind: "procedural",
        workspaceId: repo,
        importance: 0.5,
        tags: used.map(({ name }) => name),
        content: limitText(redact(`${about.join(", ")}: ${text}`), 50, MAX_LESSON_CHARS),
        metadata: { pr, key, night },
      });
      return asLesson(record);
    },

    async storedTonight() {
      return (await all()).filter(({ metadata }) => metadata?.night === night).map(asLesson);
    },
  };
}

function asLesson({ content, metadata }: MemoryRecord): Lesson {
  return { pr: Number(metadata?.pr), text: content };
}

const SAYS_WHY = /error|fail|expected|cannot|can't|unexpected|not found|undefined|exception|warning/i;

/** The first line of an output that says what is wrong, without the numbers and paths that differ each time. */
export function errorLineOf(output: string): string {
  const lines = stripVTControlCharacters(output)
    .split("\n")
    .map((line) => line.slice(0, 300).trim())
    // Lines with ">" are npm repeating the command.
    .filter((line) => /[a-z]/i.test(line) && !line.startsWith(">"));
  const line = lines.find((candidate) => SAYS_WHY.test(candidate)) ?? lines[0] ?? "";
  return line
    .split(/\s+/)
    .filter((word) => !word.includes("/"))
    .join(" ")
    .replace(/\d+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}
