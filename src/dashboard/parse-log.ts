export type LogKind = "event" | "started" | "resumed" | "heartbeat" | "finished" | "note";

export interface LogEntry {
  /** Position in the log, so that an entry can be named. */
  seq: number;
  time: string;
  ms: number;
  kind: LogKind;
  /** The pull request an event is about. */
  pr?: number;
  step?: string;
  fields: Record<string, string>;
}

const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})) (.+)$/;
const WORDS = ["started", "resumed", "heartbeat", "finished"] as const;

/**
 * The complete lines of a log. The last piece is dropped when it has no line break: the night may be
 * in the middle of writing it.
 */
export function completeLines(text: string): string[] {
  const pieces = text.split("\n");
  pieces.pop();
  return pieces.filter((line) => line.trim() !== "");
}

/** Reads `key=value` pairs, where a value is a bare word or a JSON string. Null when the text is not that. */
export function parseFields(text: string): Record<string, string> | null {
  const fields: Record<string, string> = {};
  let at = 0;
  while (at < text.length) {
    if (text[at] === " ") {
      at += 1;
      continue;
    }
    const equals = text.indexOf("=", at);
    const key = equals < 0 ? "" : text.slice(at, equals);
    if (key === "" || /[\s"]/.test(key)) return null;
    at = equals + 1;
    if (text[at] === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      if (end >= text.length) return null;
      try {
        fields[key] = String(JSON.parse(text.slice(at, end + 1)));
      } catch {
        return null;
      }
      at = end + 1;
    } else {
      let end = at;
      while (end < text.length && text[end] !== " ") end += 1;
      fields[key] = text.slice(at, end);
      at = end;
    }
  }
  return fields;
}

/** One log line, or null for a line that is not in the log's format. */
export function parseLogLine(line: string, seq = 0): LogEntry | null {
  const match = LINE.exec(line);
  if (!match) return null;
  const [, time = "", text = ""] = match;
  const ms = Date.parse(time);
  if (Number.isNaN(ms)) return null;

  const word = WORDS.find((name) => text === name || text.startsWith(`${name} `));
  const fields = parseFields(word ? text.slice(word.length) : text);
  if (fields === null) return null;
  if (word) return { seq, time, ms, kind: word, fields };

  const pr = fields.pr === undefined ? undefined : Number(fields.pr);
  if (pr !== undefined && !Number.isInteger(pr)) return null;
  if (pr === undefined && "note" in fields) return { seq, time, ms, kind: "note", fields };
  return { seq, time, ms, kind: "event", pr, step: fields.step, fields };
}

/** Every readable entry of a log, in order. */
export function parseLog(text: string): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const line of completeLines(text)) {
    const entry = parseLogLine(line, entries.length);
    if (entry) entries.push(entry);
  }
  return entries;
}
