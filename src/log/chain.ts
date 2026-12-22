import { createHash } from "node:crypto";

/** The value before the first line of every log. */
export const CHAIN_START = "pr-goalie-night-shift";

const CHAIN_FIELD = / chain=([0-9a-f]{12})$/;

/** The first 12 characters of SHA-256 over the previous line's chain value and this line's text. */
export function chainOf(previous: string, text: string): string {
  return createHash("sha256").update(previous).update(text).digest("hex").slice(0, 12);
}

/** A line's text without its chain field, and the field's value, or null when it has none. */
export function splitChain(line: string): { text: string; chain: string | null } {
  const match = CHAIN_FIELD.exec(line);
  return match ? { text: line.slice(0, match.index), chain: match[1]! } : { text: line, chain: null };
}

export interface ChainCheck {
  /** Every chained line matches, and at least one line is chained. */
  intact: boolean;
  /** Complete lines read. */
  lines: number;
  /** Lines cut short by a kill. They carry no chain, but the next line's chain covers them. */
  cut: number;
  /** The number, from 1, of the first line that does not match. */
  firstBad: number | null;
  /** False for a log written before lines were chained. */
  chained: boolean;
  /** The value the next line continues from. */
  last: string;
}

/**
 * Checks the chain of a log. A complete line without a chain field is a line a kill cut short: it is
 * folded into the chain, so that changing it breaks the line after it. A last line with no line break
 * is still being written, and is not read.
 */
export function checkChain(text: string): ChainCheck {
  const lines = text.split("\n");
  lines.pop();
  let last = CHAIN_START;
  let cut = 0;
  let chained = 0;
  let firstBad: number | null = null;
  lines.forEach((line, index) => {
    const { text: body, chain } = splitChain(line);
    const expected = chainOf(last, body);
    if (chain === null) cut += 1;
    else {
      chained += 1;
      if (chain !== expected && firstBad === null) firstBad = index + 1;
    }
    last = expected;
  });
  return { intact: firstBad === null && chained > 0, lines: lines.length, cut, firstBad, chained: chained > 0, last };
}

/** What verify-log prints for a check. */
export function describeChain({ intact, lines, cut, firstBad, chained }: ChainCheck): string {
  if (firstBad !== null) return `changed: line ${firstBad} does not match its chain`;
  if (!chained) return lines === 0 ? "empty: no lines yet" : `not chained: ${lines} lines written before logs were chained`;
  const cuts = cut > 0 ? ` (${cut} cut short by a restart)` : "";
  return intact ? `intact, ${lines} lines${cuts}` : `changed`;
}
