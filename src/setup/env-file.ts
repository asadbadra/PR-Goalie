// Reading and changing a .env file in the format Node's --env-file reads. Values are never logged.

const LINE = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/;

function unquote(raw: string): string {
  const quote = raw[0];
  if ((quote === '"' || quote === "'") && raw.length >= 2 && raw.endsWith(quote)) return raw.slice(1, -1);
  // An unquoted value ends at a comment.
  return raw.replace(/\s+#.*$/, "");
}

/** The values a .env file sets. A name set twice keeps its last value, as Node does. */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const match = LINE.exec(line);
    if (match) values[match[1]!] = unquote(match[2]!);
  }
  return values;
}

/** A value as one line of a .env file. Throws for one that cannot be written safely. */
export function formatValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("a value cannot hold a line break");
  if (/^[\w.:/@+,=-]*$/.test(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"') && !value.includes("\\")) return `"${value}"`;
  throw new Error("a value cannot hold both kinds of quote");
}

/**
 * The file with these values set. A name already there is replaced only when `replace` allows it, which
 * the caller sets after asking; a blank one counts as unset. Everything else in the file stays as it was.
 */
export function setEnvValues(
  text: string,
  values: Record<string, string>,
  replace: ReadonlySet<string> = new Set(),
): string {
  const lines = text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  for (const [name, value] of Object.entries(values)) {
    const line = `${name}=${formatValue(value)}`;
    const index = lines.findIndex((one) => !/^\s*#/.test(one) && LINE.exec(one)?.[1] === name);
    if (index < 0) {
      lines.push(line);
      continue;
    }
    const current = unquote(LINE.exec(lines[index]!)![2]!);
    if (current.trim() !== "" && !replace.has(name)) throw new Error(`${name} is already set in .env`);
    lines[index] = line;
  }
  return `${lines.join("\n")}\n`;
}

/** The .gitignore text with .env in it, or null when it is there already. */
export function withEnvIgnored(text: string | null): string | null {
  const lines = (text ?? "").split(/\r?\n/).map((line) => line.trim());
  if (lines.some((line) => line === ".env" || line === "/.env")) return null;
  const base = text === null || text === "" ? "" : text.endsWith("\n") ? text : `${text}\n`;
  return `${base}.env\n`;
}
