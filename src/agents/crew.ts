import { agent, createOmega, type ModelProvider } from "@future-agi/omega-core";
import { createTirionTool, type TirionOptions } from "../tools/tirion.js";
import { type Diagnosis, type DiagnosisInput, diagnose, diagnoserAgent } from "./diagnoser.js";
import { type Report, reporterAgent, type ReportInput, writeReport } from "./reporter.js";
import { type Review, review, reviewerAgent, type ReviewInput } from "./reviewer.js";

/** One agent passing a pull request on, for the run log. */
export interface Handoff {
  from: "diagnoser" | "reviewer";
  to: "fixer" | "human";
  pr: number;
  reason: string;
}

export interface CrewOptions {
  /** From `getModel()`. Without one, every agent gives its plain-code answer. */
  model?: ModelProvider;
  tirion?: TirionOptions;
}

const fixerAgent = (model: string | undefined, tirion: TirionOptions | undefined) =>
  agent({
    id: "fixer",
    name: "Fixer",
    description: "Has Tirion repair the code of a pull request.",
    model,
    instructions: "You repair pull requests. You never edit code yourself: hand every change to run_tirion.",
    tools: [createTirionTool(tirion)],
    skills: [],
  });

/**
 * The crew as one Omega app. The Diagnoser's handoff is made here in code, not by the model through
 * Omega's handoff tool: the plain-code rules have the last word, and the agents that read untrusted text
 * get no tools.
 */
export function createCrew({ model, tirion }: CrewOptions = {}) {
  const app = createOmega({
    providers: model ? [model] : [],
    agents: [
      diagnoserAgent(model?.id),
      reviewerAgent(model?.id),
      reporterAgent(model?.id),
      fixerAgent(model?.id, tirion),
    ],
  });

  return {
    app,

    async diagnose(input: DiagnosisInput): Promise<{ diagnosis: Diagnosis; handoff: Handoff }> {
      const diagnosis = await diagnose(input, model, app);
      const handoff: Handoff = {
        from: "diagnoser",
        to: diagnosis.repairable ? "fixer" : "human",
        pr: input.pr,
        reason: `${diagnosis.cause}: ${diagnosis.summary}`,
      };
      return { diagnosis, handoff };
    },

    /** There is a handoff only when the Reviewer vetoes the repair. */
    async review(input: ReviewInput): Promise<{ review: Review; handoff?: Handoff }> {
      const result = await review(input, model, app);
      if (result.approve) return { review: result };
      const reason = result.concerns.join("; ");
      return { review: result, handoff: { from: "reviewer", to: "human", pr: input.pr, reason } };
    },

    writeReport: (input: ReportInput): Promise<Report> => writeReport(input, model, app),
  };
}
