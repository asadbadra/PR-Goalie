import { agent, createOmega, type ModelProvider } from "@future-agi/omega-core";
import { createTirionTool, type TirionOptions } from "../tools/tirion.js";
import type { Handoff } from "../types.js";
import { type MakeApp, MAX_TOOL_TURNS } from "./ask.js";
import { type Diagnosis, type DiagnosisInput, diagnose, diagnoserAgent } from "./diagnoser.js";
import { type Report, reporterAgent, type ReportInput, writeReport } from "./reporter.js";
import { type Review, review, reviewerAgent, type ReviewInput } from "./reviewer.js";
import type { Investigation } from "./tools/investigation.js";

export interface CrewOptions {
  /** From `getModel()`. Without one, every agent gives its plain-code answer. */
  model?: ModelProvider;
  tirion?: TirionOptions;
}

const fixerAgent = (model: string, tirion: TirionOptions | undefined) =>
  agent({
    id: "fixer",
    name: "Fixer",
    description: "Has Tirion repair the code of a pull request.",
    model,
    instructions: "You repair pull requests. You never edit code yourself: hand every change to run_tirion.",
    tools: [createTirionTool(tirion)],
    skills: [],
  });

/** Stands for the person who reads the comment, so that Omega has an agent to hand to. It never runs. */
const humanAgent = (model: string) =>
  agent({
    id: "human",
    name: "Human",
    description: "A person, for whatever a small code change cannot put right.",
    model,
    instructions: "You stand for a person. Do nothing.",
    tools: [],
    skills: [],
  });

/**
 * The crew, as agents of one Omega app. The Diagnoser and the Reviewer hand over through Omega's handoff
 * tool. Omega checks the route and its payload, and stops there: the rules in this code decide where the
 * pull request really goes, and the repair itself is `repairLoop`, not a model with Tirion as a tool.
 */
export function createCrew({ model, tirion }: CrewOptions = {}) {
  const makeApp: MakeApp = (provider) =>
    createOmega({
      providers: [provider],
      agents: [
        diagnoserAgent(provider.id),
        reviewerAgent(provider.id),
        reporterAgent(provider.id),
        fixerAgent(provider.id, tirion),
        humanAgent(provider.id),
      ],
      maxTurns: MAX_TOOL_TURNS,
    });

  return {
    async diagnose(
      input: DiagnosisInput,
      investigation?: Investigation,
    ): Promise<{ diagnosis: Diagnosis; handoff: Handoff }> {
      const diagnosis = await diagnose(input, model, { makeApp, investigation });
      const { cause, summary, repairable, requested } = diagnosis;
      const handoff: Handoff = {
        from: "diagnoser",
        to: repairable ? "fixer" : "human",
        pr: input.pr,
        reason: `${cause}: ${summary}`,
        ...(requested === "fixer" &&
          !repairable && { overruled: `asked for the fixer, but ${cause} is never repaired` }),
      };
      return { diagnosis, handoff };
    },

    /** There is a handoff only when the Reviewer does not approve the repair. */
    async review(input: ReviewInput): Promise<{ review: Review; handoff?: Handoff }> {
      const result = await review(input, model, makeApp);
      if (result.approve) return { review: result };
      const { sendBackObstacle } = input;
      const wantsFixer = result.requested === "fixer";
      const handoff: Handoff = {
        from: "reviewer",
        to: wantsFixer && sendBackObstacle === undefined ? "fixer" : "human",
        pr: input.pr,
        reason: result.concerns.join("; "),
        ...(wantsFixer &&
          sendBackObstacle !== undefined && {
            overruled: `asked for the fixer, but ${sendBackObstacle}`,
          }),
      };
      return { review: result, handoff };
    },

    writeReport: (input: ReportInput): Promise<Report> => writeReport(input, model, makeApp),
  };
}
