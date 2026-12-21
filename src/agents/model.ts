import { createProviderFromModel, describeModelRoute, type ModelProvider } from "@future-agi/omega-core";
import { type CallBudgetedModel, withCallBudget } from "@future-agi/omega-core/testing";

export interface ModelOptions {
  /** The most model calls one night may make. Default 400. */
  maxModelCalls?: number;
  /** Default `process.env`. */
  env?: Record<string, string | undefined>;
  /** For tests. */
  fetch?: typeof fetch;
}

/**
 * The model named by OMEGA_MODEL (`vendor:model`), behind a call budget, or undefined when none is
 * named. Throws when the setting cannot work, naming the missing variable but never a value.
 * The budget lives in memory: after a restart, pass the calls that are left as `maxModelCalls`.
 */
export function getModel(options: ModelOptions = {}): CallBudgetedModel | undefined {
  const { maxModelCalls = 400, env = process.env } = options;
  const name = env.OMEGA_MODEL?.trim();
  if (!name) return undefined;
  if (!name.includes(":")) {
    throw new Error(`OMEGA_MODEL must look like vendor:model, such as openai:gpt-5.4, not "${name}"`);
  }
  for (const group of describeModelRoute(name, { env }).requiredEnv) {
    if (!group.some((variable) => env[variable]?.trim())) {
      throw new Error(`OMEGA_MODEL=${name} needs ${group.join(" or ")}`);
    }
  }
  const provider: ModelProvider = createProviderFromModel(name, {
    env,
    // Among these defaults is Anthropic's own web search and fetch. The agents read untrusted text, so
    // they get no tools of any kind.
    providerDefaults: false,
    ...(options.fetch && { fetch: options.fetch }),
  });
  return withCallBudget(provider, { maxCalls: maxModelCalls, label: "PR Goalie night" });
}
