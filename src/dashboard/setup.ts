import { delimiter, join } from "node:path";

export interface SetupItem {
  id: string;
  label: string;
  status: "ok" | "missing" | "unknown";
  help: string;
  /** The night cannot start while it is missing. The others have a fallback, or are for the dashboard. */
  required: boolean;
}

export interface SetupInput {
  /** Only whether each variable is set is ever used. */
  env: Record<string, string | undefined>;
  /** Whether a file is there. The programs are never run. */
  fileExists: (path: string) => boolean;
  runsExists: boolean;
}

export const MODEL_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "DEEPSEEK_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
  "XAI_API_KEY",
  "AGENTCC_API_KEY",
  "OMEGA_MODEL_API_KEY",
];

const isSet = (env: SetupInput["env"], name: string): boolean => (env[name] ?? "").trim() !== "";

/** Whether a program is in one of the PATH folders. It is looked for, never run. */
export function onPath({ env, fileExists }: Pick<SetupInput, "env" | "fileExists">, program: string): boolean {
  const folders = (env.PATH ?? "").split(delimiter).filter((folder) => folder !== "");
  const names = [program, `${program}.exe`, `${program}.cmd`];
  return folders.some((folder) => names.some((name) => fileExists(join(folder, name))));
}

const item = (
  id: string,
  label: string,
  status: SetupItem["status"],
  help: string,
  required = false,
): SetupItem => ({ id, label, status, help, required });

export const TIRION_FALLBACK = "Without it no repair is tried, and pull requests that need one are set aside for you.";
export const SONAR_FALLBACK = "Without it the gate steps are skipped, and no pull request is called ready on gate grounds.";

/** The checklist for a night. The environment is this dashboard's own, which may not be the night's. */
export function checkSetup(input: SetupInput): SetupItem[] {
  const { env } = input;
  const hasModel = isSet(env, "OMEGA_MODEL");
  const hasKey = MODEL_KEYS.some((name) => isSet(env, name));
  const missing = (found: boolean): SetupItem["status"] => (found ? "ok" : "missing");
  return [
    item("git", "git on PATH", missing(onPath(input, "git")), "Install git.", true),
    item("gh", "gh on PATH", missing(onPath(input, "gh")), "Install the GitHub CLI and run gh auth login.", true),
    item("tirion", "tirion on PATH", missing(onPath(input, "tirion")), `Install Tirion and sign in. ${TIRION_FALLBACK}`),
    item(
      "model",
      "OMEGA_MODEL set",
      missing(hasModel),
      "Set it to vendor:model. Without it, plain rules take the agents' place.",
    ),
    item(
      "key",
      "Model key set",
      hasModel ? missing(hasKey) : "unknown",
      hasModel ? "Set the key of the model's vendor." : "Not needed until OMEGA_MODEL is set.",
      // A model without its key stops the night before it starts.
      hasModel,
    ),
    item(
      "sonar",
      "SONAR_PROJECT_KEY set",
      missing(isSet(env, "SONAR_PROJECT_KEY")),
      `Set it to the repository's project on SonarQube Cloud. ${SONAR_FALLBACK}`,
    ),
    item(
      "runs",
      "runs/ folder present",
      missing(input.runsExists),
      "Start a night from this folder, or pass --run.",
    ),
  ];
}
