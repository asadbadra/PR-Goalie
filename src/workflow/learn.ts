import { errorLineOf, type Lesson, type Trigger } from "../agents/lessons.js";
import type { CrewContext } from "./crew-context.js";
import { type PrRecord, problemsOf } from "./steps.js";

type Memory = Pick<CrewContext, "lessons" | "log">;

/** Earlier lessons about what is red here. A memory that cannot be read must not cost the PR its repair. */
export async function recallLessons(
  record: PrRecord,
  { lessons, log }: Memory,
): Promise<Lesson[]> {
  try {
    return await lessons.recall(triggersOf(record));
  } catch (error) {
    log.event({ pr: record.pr.pr, step: "lessons-not-recalled", reason: String(error) });
    return [];
  }
}

/** Stores what a finished repair taught, when a model was there to say it. */
export async function learnFrom(record: PrRecord, { lessons, log }: Memory): Promise<void> {
  const { pr, headSha, mainSha } = record.pr;
  const refusedBy = record.sync.refusedBy ?? record.repair?.refusedBy;
  // A refusal is the Guard's plain fact, so it is remembered with or without a model.
  const text = refusedBy
    ? `Not enough: ${refusedBy}. Tried: ${record.repair?.loop?.tried || "resolving the conflicts with main"}`
    : lessonOf(record);
  if (text === undefined) return;
  try {
    const key = `${pr}:${headSha}:${mainSha}`;
    const stored = await lessons.store({ pr, key, triggers: triggersOf(record), text });
    if (stored) log.event({ pr, step: "lesson-stored", lesson: stored.text });
  } catch (error) {
    // Also when Omega's memory refuses a text that looks like a secret.
    log.event({ pr, step: "lesson-not-stored", reason: String(error) });
  }
}

function lessonOf({ repair, resonar }: PrRecord): string | undefined {
  const { diagnosis, loop, review } = repair ?? {};
  if (!diagnosis?.usedModel || !loop) return undefined;
  const cause = `Cause: ${diagnosis.cause}.`;
  if (loop.status !== "repaired") {
    return `${cause} Not enough: ${loop.reason}. Tried: ${loop.tried}`;
  }
  if (!review?.usedModel) return undefined;
  if (!review.approve) {
    return `${cause} Not enough: ${review.concerns.join(" ")} Tried: ${review.explanation}`;
  }
  return resonar?.gate.status === "passed" ? `${cause} Fixed: ${review.explanation}` : undefined;
}

function triggersOf(record: PrRecord): Trigger[] {
  const { failures, sonarIssues } = problemsOf(record);
  const triggers = new Map<string, string>();
  for (const { name, outputTail } of failures) triggers.set(name, errorLineOf(outputTail));
  for (const { rule, message } of sonarIssues) {
    if (!triggers.has(rule)) triggers.set(rule, errorLineOf(message));
  }
  if (triggers.size === 0 && record.sync.status === "unresolved") triggers.set("merge-conflict", "");
  return [...triggers].map(([name, error]) => ({ name, error }));
}
