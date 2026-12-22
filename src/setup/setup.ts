import { checkSetup, type SetupItem } from "../dashboard/setup.js";
import { isRepoName } from "../night/settings.js";
import { parseEnvFile, setEnvValues, withEnvIgnored } from "./env-file.js";

export type Env = Record<string, string | undefined>;

/** Everything the setup touches, so that tests can stand in for the terminal and the files. */
export interface SetupIo {
  /** The environment the command started with. */
  env: Env;
  /** The text of .env, or null when there is none. */
  envFile: string | null;
  /** The text of .gitignore, or null when there is none. */
  gitignore: string | null;
  fileExists: (path: string) => boolean;
  /** Asks a question and returns the answer, "" for none. */
  ask: (question: string) => Promise<string>;
  /** The same, without showing what is typed. */
  askSecret: (question: string) => Promise<string>;
  print: (line: string) => void;
  writeEnvFile: (text: string) => void;
  writeGitignore: (text: string) => void;
  /** The keys a model needs: each group is one key, by any of its names. Throws for an unknown vendor. */
  keyGroupsFor: (model: string) => string[][];
}

const isSet = (env: Env, name: string) => (env[name] ?? "").trim() !== "";

/** The dashboard's checklist, without its own item, and with the two settings only the command line needs. */
export function setupItems(
  env: Env,
  fileExists: (path: string) => boolean,
  keyGroupsFor?: SetupIo["keyGroupsFor"],
): SetupItem[] {
  const items = checkSetup({ env, fileExists, runsExists: true }).filter(({ id }) => id !== "runs");
  // The model's own key names, where they are known, rather than any key at all.
  const key = items.find(({ id }) => id === "key");
  const model = env.OMEGA_MODEL?.trim() ?? "";
  if (key && model !== "" && keyGroupsFor) {
    try {
      const groups = keyGroupsFor(model);
      const found = groups.every((group) => group.some((name) => isSet(env, name)));
      key.status = found ? "ok" : "missing";
      if (!found) key.help = `Set ${groups.map((group) => group.join(" or ")).join(" and ")}.`;
    } catch {
      // An unknown vendor: the dashboard's own guess stands.
    }
  }
  const repo = env.PR_GOALIE_REPO?.trim() ?? "";
  items.unshift({
    id: "repo",
    label: "PR_GOALIE_REPO set",
    status: isRepoName(repo) ? "ok" : "missing",
    help: repo === "" ? "The repository to work on, or pass --repo owner/name." : `"${repo}" is not an owner/name.`,
    required: false,
  });
  const hasProject = isSet(env, "SONAR_PROJECT_KEY");
  items.push({
    id: "sonar-token",
    label: "SONAR_TOKEN set",
    status: isSet(env, "SONAR_TOKEN") ? "ok" : hasProject ? "missing" : "unknown",
    help: "Needed only when the SonarQube project is private.",
    required: false,
  });
  return items;
}

/** One line for each item, ok or missing, with how to fix what is missing. Never a value of a secret. */
export function describeItems(items: SetupItem[]): string[] {
  return items.map(({ label, status, help, required }) => {
    if (status === "ok") return `  ok       ${label}`;
    if (status === "unknown") return `  -        ${label}: ${help}`;
    return `  missing  ${label}${required ? "" : " (optional)"}: ${help}`;
  });
}

/** What stops the night from starting: the required items that are missing. */
export const blockers = (items: SetupItem[]): SetupItem[] =>
  items.filter(({ required, status }) => required && status === "missing");

function verdictLine(items: SetupItem[]): string {
  const blocking = blockers(items);
  if (blocking.length > 0) {
    return `The night cannot start: ${blocking.map(({ label }) => label).join(", ")} missing.`;
  }
  const repo = items.find(({ id }) => id === "repo")?.status === "ok";
  return `The night can start: npm start${repo ? "" : " -- --repo owner/name"}`;
}

/**
 * Reports the checklist, then asks for what is missing and writes it to .env. With `check` it only
 * reports. Returns the exit code: 1 when the night cannot start.
 */
export async function runSetup(io: SetupIo, { check = false } = {}): Promise<number> {
  const inFile = parseEnvFile(io.envFile ?? "");
  // As Node's --env-file does: what the environment already has wins over the file.
  const known = (): Env => ({ ...inFile, ...io.env, ...added });
  const added: Record<string, string> = {};
  const replace = new Set<string>();

  io.print("PR Goalie setup");
  const before = setupItems(known(), io.fileExists, io.keyGroupsFor);
  for (const line of describeItems(before)) io.print(line);
  if (check) {
    io.print(verdictLine(before));
    return blockers(before).length > 0 ? 1 : 0;
  }

  /** Whether a value may be asked for: unset, or set in .env and the user agrees to replace it. */
  async function mayAsk(name: string, isGood: (value: string) => boolean): Promise<boolean> {
    const value = known()[name]?.trim() ?? "";
    if (value === "") return true;
    if (isGood(value)) return false;
    if (isSet(io.env, name)) {
      io.print(`${name} is set outside .env and cannot be used; change it there.`);
      return false;
    }
    const answer = await io.ask(`${name} in .env cannot be used. Replace it? [y/N] `);
    if (!/^y(es)?$/i.test(answer.trim())) return false;
    replace.add(name);
    return true;
  }

  async function askFor(name: string, question: string, isGood: (value: string) => boolean, secret = false) {
    const answer = (await (secret ? io.askSecret : io.ask)(question)).trim();
    if (answer === "") return;
    if (!isGood(answer) || /[\r\n]/.test(answer)) {
      io.print(`That cannot be used for ${name}; it is left unset.`);
      return;
    }
    added[name] = answer;
  }

  const anything = () => true;
  const isModel = (value: string) => /^[\w.-]+:\S+$/.test(value);
  if (await mayAsk("PR_GOALIE_REPO", isRepoName)) {
    await askFor("PR_GOALIE_REPO", "Repository to work on, as owner/name (Enter to skip): ", isRepoName);
  }
  if (await mayAsk("SONAR_PROJECT_KEY", anything)) {
    await askFor("SONAR_PROJECT_KEY", "SonarQube Cloud project key (Enter to skip the gate): ", (value) => /^\S+$/.test(value));
  }
  if (isSet(known(), "SONAR_PROJECT_KEY") && !isSet(known(), "SONAR_TOKEN")) {
    await askFor("SONAR_TOKEN", "SonarQube token, only for a private project (Enter to skip): ", anything, true);
  }
  if (await mayAsk("OMEGA_MODEL", isModel)) {
    await askFor("OMEGA_MODEL", "Model for the agents, as vendor:model (Enter to use plain rules): ", isModel);
  }
  const model = known().OMEGA_MODEL?.trim() ?? "";
  if (isModel(model)) {
    let groups: string[][] = [];
    try {
      groups = io.keyGroupsFor(model);
    } catch {
      io.print(`The vendor of ${model} is not known here: set its key in .env yourself.`);
    }
    for (const group of groups) {
      const name = group[0];
      if (name === undefined || group.some((one) => isSet(known(), one))) continue;
      await askFor(name, `${name}, for ${model} (Enter to skip): `, anything, true);
    }
  }

  const names = Object.keys(added);
  if (names.length > 0) {
    io.writeEnvFile(setEnvValues(io.envFile ?? "", added, replace));
    // Names only: a key is never shown again.
    io.print(`Wrote ${names.join(", ")} to .env.`);
  }
  const ignored = withEnvIgnored(io.gitignore);
  if (ignored !== null) {
    io.writeGitignore(ignored);
    io.print("Added .env to .gitignore.");
  }
  const after = setupItems(known(), io.fileExists, io.keyGroupsFor);
  io.print(verdictLine(after));
  return blockers(after).length > 0 ? 1 : 0;
}
