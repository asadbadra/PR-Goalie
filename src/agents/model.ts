import { createProviderFromModel, describeModelRoute, type ModelProvider } from "@future-agi/omega-core";
import { type CallBudgetedModel, withCallBudget } from "@future-agi/omega-core/testing";

export interface ModelOptions {
  /** The most model calls one night may make. Default 1500. */
  maxModelCalls?: number;
  /** Default `process.env`. */
  env?: Record<string, string | undefined>;
  /** For tests. */
  fetch?: typeof fetch;
  /** The first wait after a refused call. It doubles each time, up to a minute. Default 5 seconds. */
  retryDelayMs?: number;
}

/**
 * The model named by OMEGA_MODEL (`vendor:model`), behind a call budget, or undefined when none is
 * named. Throws when the setting cannot work, naming the missing variable but never a value.
 * The budget lives in memory: after a restart, pass the calls that are left as `maxModelCalls`.
 */
export function getModel(options: ModelOptions = {}): CallBudgetedModel | undefined {
  const { maxModelCalls = 1500, env = process.env, retryDelayMs = 5_000 } = options;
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
    // they get no tool that reaches the network.
    providerDefaults: false,
    // Has Omega put its retrying provider around the model. A free key allows few calls a minute, so a
    // refused call waits for the next minute instead of failing the agent. The budget counts it once.
    retry: { maxRetries: 6, baseDelayMs: retryDelayMs, maxDelayMs: 60_000 },
    ...(options.fetch && { fetch: options.fetch }),
  });
  return withCallBudget(provider, { maxCalls: maxModelCalls, label: "PR Goalie night" });
}
