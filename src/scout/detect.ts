import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { RepoProfile } from "../types.js";
import { isRecord, OVERRIDE_FILE, readIfExists } from "./files.js";

type PackageManager = "npm" | "pnpm" | "yarn";

// In detection order: the first manager with a lockfile present wins.
const LOCKFILES: [PackageManager, string[]][] = [
  ["pnpm", ["pnpm-lock.yaml"]],
  ["yarn", ["yarn.lock"]],
  ["npm", ["package-lock.json", "npm-shrinkwrap.json"]],
];

const CLEAN_INSTALL: Record<PackageManager, string> = {
  npm: "npm ci",
  pnpm: "pnpm install --frozen-lockfile",
  yarn: "yarn install --frozen-lockfile",
};

// The only scripts ever run, in order; the first name present in each group is
// used. Matching exact names is what keeps out scripts that watch, serve,
// deploy, publish or release, such as `test:watch` or `build:deploy`.
const CHECK_SCRIPTS = [["lint"], ["typecheck", "type-check"], ["test"], ["build"]];

const PROTECTED_ROOT_FILES = [
  // Lockfiles
  /^(pnpm-lock\.yaml|yarn\.lock|package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?)$/,
  // Lint
  /^\.(eslintrc|stylelintrc|prettierrc)(\..+)?$/,
  /^\.(eslintignore|stylelintignore|prettierignore|oxlintrc\.json)$/,
  /^(eslint|stylelint|prettier)\.config\.[^.]+$/,
  /^\.?biome\.jsonc?$/,
  // Type check
  /^(tsconfig(\..+)?|jsconfig)\.json$/,
  // Tests; Vitest also reads its settings from vite.config.*
  /^(vitest|vite|jest|playwright|cypress|ava)\.config\.[^.]+$/,
  /^vitest\.workspace\.[^.]+$/,
  /^karma\.conf\.[^.]+$/,
  /^\.(mocharc|nycrc|c8rc)(\..+)?$/,
];

export function defaultTimeoutSec(checkName: string): number {
  return checkName === "test" ? 600 : 300;
}

/** Works out a profile from the repository's files. Runs nothing. */
export async function detectProfile(repoPath: string): Promise<RepoProfile> {
  const rootFiles = (await readdir(repoPath)).sort();
  const found = await readManifest(repoPath);
  const manifest = found ?? {};
  const manager = detectManager(manifest, rootFiles);

  return {
    install: found === null ? "" : installCommand(manifest, manager, rootFiles),
    checks: detectChecks(manifest, manager),
    protectedPaths: [
      ".github/",
      // Listed even when absent, so a repair can neither edit nor add one to drop a failing check.
      OVERRIDE_FILE,
      ...rootFiles.filter((file) => PROTECTED_ROOT_FILES.some((pattern) => pattern.test(file))),
    ],
    source: "detected",
  };
}

async function readManifest(repoPath: string): Promise<Record<string, unknown> | null> {
  const path = join(repoPath, "package.json");
  const text = await readIfExists(path);
  if (text === null) return null;

  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${(error as Error).message}`, { cause: error });
  }
  if (!isRecord(manifest)) throw new Error(`${path} must contain a JSON object`);
  return manifest;
}

function detectManager(manifest: Record<string, unknown>, rootFiles: string[]): PackageManager {
  // The field looks like "pnpm@9.1.0". It is an explicit choice, so it beats the lockfile.
  const field = manifest.packageManager;
  const declared = typeof field === "string" ? field.split("@")[0] : undefined;
  const byField = LOCKFILES.find(([manager]) => manager === declared);
  const byLockfile = LOCKFILES.find(([manager]) => hasLockfile(manager, rootFiles));
  return (byField ?? byLockfile)?.[0] ?? "npm";
}

function installCommand(
  manifest: Record<string, unknown>,
  manager: PackageManager,
  rootFiles: string[],
): string {
  if (!hasLockfile(manager, rootFiles)) return `${manager} install`;
  // Yarn 2 replaced --frozen-lockfile with --immutable.
  const yarnMajor = /^yarn@(\d+)/.exec(String(manifest.packageManager))?.[1];
  if (Number(yarnMajor) >= 2) return "yarn install --immutable";
  return CLEAN_INSTALL[manager];
}

function hasLockfile(manager: PackageManager, rootFiles: string[]): boolean {
  return LOCKFILES.some(
    ([name, files]) => name === manager && files.some((file) => rootFiles.includes(file)),
  );
}

function detectChecks(
  manifest: Record<string, unknown>,
  manager: PackageManager,
): RepoProfile["checks"] {
  const scripts = isRecord(manifest.scripts) ? manifest.scripts : {};
  return CHECK_SCRIPTS.flatMap((names) => {
    const name = names.find((candidate) => typeof scripts[candidate] === "string");
    if (name === undefined) return [];
    return [{ name, command: `${manager} run ${name}`, timeoutSec: defaultTimeoutSec(name) }];
  });
}
