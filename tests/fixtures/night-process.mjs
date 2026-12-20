// One run of the program, for the crash test. Arguments: the folder to work in, and "hang" or "finish".
import "./ts-hooks.mjs";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const { NightQueue } = await import("../../src/state/queue.ts");
const { runNight } = await import("../../src/workflow/night.ts");

const [dir, mode] = process.argv.slice(2);
const record = (step) => appendFileSync(join(dir, "steps.log"), `${step}\n`);

await runNight({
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
      return [{ name: "test", status: "pass", durationSec: 1, outputTail: "ok" }];
    },
  },
});
