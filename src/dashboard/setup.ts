import { delimiter, join } from "node:path";

export interface SetupItem {
  id: string;
  label: string;
  status: "ok" | "missing" | "unknown";
  help: string;
}

export interface SetupInput {
  /** Only whether each variable is set is ever used. */
  env: Record<string, string | undefined>;
  /** Whether a file is there. The programs are never run. */
  fileExists: (path: string) => boolean;
  runsExists: boolean;
}

const MODEL_KEYS = [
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

function onPath({ env, fileExists }: SetupInput, program: string): boolean {
  const folders = (env.PATH ?? "").split(delimiter).filter((folder) => folder !== "");
  const names = [program, `${program}.exe`, `${program}.cmd`];
  return folders.some((folder) => names.some((name) => fileExists(join(folder, name))));
}

const item = (
  id: string,
  label: string,
  status: SetupItem["status"],
  help: string,
): SetupItem => ({ id, label, status, help });

/** The checklist for a night. The environment is this dashboard's own, which may not be the night's. */
export function checkSetup(input: SetupInput): SetupItem[] {
  const { env } = input;
  const hasModel = isSet(env, "OMEGA_MODEL");
  const hasKey = MODEL_KEYS.some((name) => isSet(env, name));
  const missing = (found: boolean): SetupItem["status"] => (found ? "ok" : "missing");
  return [
    item("gh", "gh on PATH", missing(onPath(input, "gh")), "Install the GitHub CLI and run gh auth login."),
    item("tirion", "tirion on PATH", missing(onPath(input, "tirion")), "Install Tirion and sign in."),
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
    ),
    item(
      "sonar",
      "SONAR_PROJECT_KEY set",
      missing(isSet(env, "SONAR_PROJECT_KEY")),
      "The night cannot start without it.",
    ),
    item(
      "runs",
      "runs/ folder present",
      missing(input.runsExists),
      "Start a night from this folder, or pass --run.",
    ),
  ];
}
