/**
 * The Guard's hard rules: plain code that refuses a repair which passes the checks by weakening them.
 * Each rule is a pure function of the files the repair changed. The Reviewer is asked only when all pass.
 */
import { gitFiles, tryGit } from "../tools/git.js";

/** One file as it was before the repair and after it. Null means the file is not there. */
export interface FileChange {
  path: string;
  before: string | null;
  after: string | null;
}

export interface GuardResult {
  rule: string;
  passed: boolean;
  /** For a refusal: the files that broke the rule. */
  detail: string | null;
}

type Rule = { rule: string; refuses: (change: FileChange) => boolean };

const TEST_FOLDER = /(?:^|\/)(?:tests?|__tests__|spec)\//;
const TEST_NAME = /(?:\.(?:test|spec)\.[^/]+|(?:^|\/)test_[^/]+\.py|_test\.(?:py|go))$/;

export const isTestFile = (path: string): boolean => TEST_FOLDER.test(path) || TEST_NAME.test(path);

// Each part matches characters the next cannot, so a long line cannot make it backtrack.
const TEST_CASE = /\b(?:it|test|specify)(?:\.\w+)*[ \t]*[(`]|\bdef test_\w*[ \t]*\(|\bfunc Test\w*[ \t]*\(/g;
const SKIPPED = /\.(?:skip|only|todo)\b|\b(?:xit|xtest|xdescribe|xspecify|fit|fdescribe)\s*\(|@pytest\.mark\.(?:skip|xfail)|@unittest\.skip|\bt\.Skip\(/g;
const ASSERTION = /\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(|\bassert\s|\.should\b|\bt\.(?:Error|Fatal)f?\(/g;
const SWITCH_OFF =
  /eslint-disable|@ts-ignore|@ts-nocheck|@ts-expect-error|NOSONAR|istanbul ignore|c8 ignore|v8 ignore|# ?noqa|# ?type: ?ignore|pylint: ?disable/g;
const GUARDED_FILES = [
  /^nightshift\.ya?ml$/,
  /(?:^|\/)\.github\/workflows\//,
  /(?:^|\/)\.gitlab-ci\.ya?ml$/,
  /(?:^|\/)(?:sonar-project\.properties|\.sonarcloud\.properties)$/,
  /(?:^|\/)\.(?:eslintrc|stylelintrc|prettierrc|mocharc|nycrc|c8rc)(?:\.[^/]+)?$/,
  /(?:^|\/)\.(?:eslintignore|prettierignore)$/,
  /(?:^|\/)(?:eslint|stylelint|prettier|vitest|vite|jest|playwright|cypress|ava|karma)\.(?:config|conf|workspace)\.[^/]+$/,
  /(?:^|\/)\.?biome\.jsonc?$/,
  /(?:^|\/)(?:tsconfig(?:\.[^/]+)?|jsconfig)\.json$/,
  /(?:^|\/)(?:pytest\.ini|setup\.cfg|tox\.ini|\.coveragerc|\.flake8|\.pylintrc|ruff\.toml|\.golangci\.ya?ml)$/,
];

const count = (text: string | null, pattern: RegExp): number => (text === null ? 0 : (text.match(pattern) ?? []).length);
const isKept = ({ before, after }: FileChange) => before !== null && after !== null;

function scriptsOf(text: string | null): string {
  try {
    return JSON.stringify((JSON.parse(text ?? "{}") as { scripts?: unknown }).scripts ?? null);
  } catch {
    // A package.json that is not JSON anymore changed its scripts too.
    return `unreadable:${text}`;
  }
}

const MAX_FILES = 300;
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * The files that differ between two commits, as they were in each. Only `paths` when it is given. It only
 * reads: nothing is checked out. Very large files are compared by whether they exist only.
 */
export async function collectChanges(
  checkout: string,
  from: string,
  to: string,
  paths?: readonly string[],
): Promise<FileChange[]> {
  const names = await gitFiles(checkout, [
    "diff", "--name-only", "-z", "--no-renames", from, to, "--", ...(paths ?? []).map((path) => `:(literal)${path}`),
  ]);
  const show = async (commit: string, path: string): Promise<string | null> => {
    const size = await tryGit(checkout, ["cat-file", "-s", `${commit}:${path}`]);
    if (size.code !== 0) return null;
    if (Number(size.stdout) > MAX_BYTES) return `[${size.stdout.trim()} bytes]`;
    return (await tryGit(checkout, ["show", `${commit}:${path}`])).stdout;
  };
  const changes: FileChange[] = [];
  for (const path of names.slice(0, MAX_FILES)) {
    changes.push({ path, before: await show(from, path), after: await show(to, path) });
  }
  return changes;
}

/** In this order. A refusal names the first rule that a file breaks. */
export const GUARD_RULES: Rule[] = [
  {
    rule: "a test file was deleted",
    refuses: ({ path, before, after }) => isTestFile(path) && before !== null && after === null,
  },
  {
    rule: "a test file has fewer test cases than before",
    refuses: (change) => isTestFile(change.path) && isKept(change) && count(change.after, TEST_CASE) < count(change.before, TEST_CASE),
  },
  {
    rule: "a test was skipped or made the only one",
    refuses: (change) => isTestFile(change.path) && isKept(change) && count(change.after, SKIPPED) > count(change.before, SKIPPED),
  },
  {
    rule: "a test file has fewer assertions than before",
    refuses: (change) => isTestFile(change.path) && isKept(change) && count(change.after, ASSERTION) < count(change.before, ASSERTION),
  },
  {
    rule: "a comment that switches a check off was added",
    refuses: ({ before, after }) => count(after, SWITCH_OFF) > count(before, SWITCH_OFF),
  },
  {
    rule: "a check's configuration or a CI workflow changed",
    refuses: ({ path, before, after }) => before !== after && GUARDED_FILES.some((file) => file.test(path)),
  },
  {
    rule: "the scripts of package.json changed",
    refuses: ({ path, before, after }) => /(?:^|\/)package\.json$/.test(path) && scriptsOf(before) !== scriptsOf(after),
  },
];

/** Every rule's result. The repair may go on only when all of them passed. */
export function checkGuardRules(changes: readonly FileChange[]): GuardResult[] {
  return GUARD_RULES.map(({ rule, refuses }) => {
    const broken = changes.filter(refuses).map(({ path }) => path);
    return { rule, passed: broken.length === 0, detail: broken.length === 0 ? null : broken.slice(0, 5).join(", ") };
  });
}

/** The reason a repair was refused, or undefined when the Guard lets it through. */
export function guardRefusal(results: readonly GuardResult[]): string | undefined {
  const broken = results.find(({ passed }) => !passed);
  return broken && `the Guard's rule refused the repair: ${broken.rule}`;
}
