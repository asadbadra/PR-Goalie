// One run of the program, for the crash test. Arguments: the folder to work in, and "hang" or "finish".
import "./ts-hooks.mjs";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const { NightQueue } = await import("../../src/state/queue.ts");
const { workQueue } = await import("../../src/workflow/work-queue.ts");

const [dir, mode] = process.argv.slice(2);
const record = (step) => appendFileSync(join(dir, "steps.log"), `${step}\n`);
const nothing = async () => null;

await workQueue({
  queue: await NightQueue.load(join(dir, "state", "queue.json")),
  stateDir: join(dir, "state"),
  runDir: join(dir, "run"),
  steps: {
    sync: async () => {
      record("sync");
      return { status: "synced" };
    },
    check: async () => {
      record("check");
      if (mode === "hang") await new Promise((resolve) => setTimeout(resolve, 60_000));
      return [{ name: "test", command: "t", status: "pass", durationSec: 1, outputTail: "ok" }];
    },
    publish: nothing,
    sonar: nothing,
    repair: nothing,
    republish: nothing,
    resonar: nothing,
    verdict: async ({ pr, check, startedAt }) => ({
      pr: pr.pr,
      verdict: "ready",
      reason: "fine",
      checks: check,
      startedAt,
      finishedAt: startedAt,
    }),
  },
});
