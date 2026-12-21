import { expect, it } from "vitest";
import { diagnose } from "../../src/agents/diagnoser.js";
import { getModel } from "../../src/agents/model.js";
import { goodDiagnosis, redPr } from "./fixtures.js";

const env = { OMEGA_MODEL: "anthropic:claude-sonnet-5-5", ANTHROPIC_API_KEY: "s3cret" };

it.each([{}, { OMEGA_MODEL: "" }, { ANTHROPIC_API_KEY: "s3cret" }])("is undefined for %j", (none) => {
  expect(getModel({ env: none })).toBeUndefined();
});

it("names what is missing from a setting that cannot work", () => {
  expect(() => getModel({ env: { OMEGA_MODEL: env.OMEGA_MODEL } })).toThrow("ANTHROPIC_API_KEY");
  expect(() => getModel({ env: { OMEGA_MODEL: "claude", ANTHROPIC_API_KEY: "s3cret" } })).toThrow(
    'must look like vendor:model, such as openai:gpt-5.4, not "claude"',
  );
});

it("waits and tries again when the vendor limits the rate, counting one call", async () => {
  let requests = 0;
  const model = getModel({
    env,
    retryDelayMs: 1,
    fetch: async () => {
      requests += 1;
      if (requests < 6) return Response.json({ error: { message: "slow down" } }, { status: 429 });
      return Response.json({
        id: "m",
        type: "message",
        role: "assistant",
        model: "claude",
        content: [{ type: "text", text: JSON.stringify(goodDiagnosis) }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
  });
  expect(await diagnose(redPr, model)).toMatchObject({ usedModel: true });
  expect(requests).toBe(6);
  expect(model?.calls).toBe(1);
});

it("offers the model none of the vendor's own tools, and stops at the call budget", async () => {
  const bodies: string[] = [];
  const model = getModel({
    env,
    maxModelCalls: 1,
    fetch: async (_url, init) => {
      bodies.push(String(init?.body));
      return Response.json({ error: { message: "no" } }, { status: 400 });
    },
  });
  expect(model?.id).toBe(env.OMEGA_MODEL);
  expect(await diagnose(redPr, model)).toMatchObject({ usedModel: false });
  const sent = bodies.length;
  expect(sent).toBeGreaterThan(0);
  for (const body of bodies) {
    expect(body).toContain("unused variable x");
    expect(body).not.toMatch(/web_search|web_fetch/);
  }

  expect(await diagnose(redPr, model)).toMatchObject({ usedModel: false });
  expect(bodies).toHaveLength(sent);
  expect(model?.calls).toBe(1);
});
