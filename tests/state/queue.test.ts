import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NightQueue, type PrRef } from "../../src/state/queue.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "goalie-queue-"));
  file = join(dir, "state", "queue.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const ref = (pr: number, headSha = `head-${pr}`, mainSha = "main-1"): PrRef => ({
  pr,
  headSha,
  mainSha,
});

async function queueOf(...refs: PrRef[]): Promise<NightQueue> {
  const queue = await NightQueue.load(file);
  await queue.add(refs);
  return queue;
}

describe("load and save", () => {
  it("starts empty when nothing was saved", async () => {
    const queue = await NightQueue.load(file);

    expect(queue.entries).toEqual([]);
    expect(queue.next()).toBeUndefined();
  });

  it("reads back every change, and leaves no temporary file", async () => {
    const queue = await queueOf(ref(1), ref(2), ref(3));
    await queue.markStarted(1);
    await queue.markDone(1);
    await queue.markStarted(2);
    await queue.markFailed(2, "no luck");

    const reloaded = await NightQueue.load(file);

    expect(reloaded.entries).toEqual(queue.entries);
    expect(reloaded.entries[1]).toMatchObject({ status: "failed", error: "no luck", attempts: 1 });
    expect(reloaded.counts()).toEqual({ pending: 1, in_progress: 0, done: 1, failed: 1 });
    expect(readdirSync(join(dir, "state"))).toEqual(["queue.json"]);
  });

  it("keeps the last good queue when a write was interrupted", async () => {
    const queue = await queueOf(ref(1), ref(2));
    await queue.markStarted(1);
    await queue.markDone(1);
    const saved = readFileSync(file, "utf8");
    // A kill partway through the next save: half a temporary file, and no rename.
    writeFileSync(`${file}.tmp`, saved.slice(0, saved.length / 2));

    const reloaded = await NightQueue.load(file);
    expect(reloaded.next()?.pr).toBe(2);

    await reloaded.markStarted(2);
    expect((await NightQueue.load(file)).next()).toMatchObject({ pr: 2, status: "in_progress" });
  });

  it.each(["", "{", "null", "{}", '{"entries":[{"pr":1}]}'])(
    "refuses an unreadable queue instead of starting over: %j",
    async (text) => {
      await queueOf(ref(1));
      writeFileSync(file, text);

      await expect(NightQueue.load(file)).rejects.toThrow("not a valid night queue");
    },
  );
});

describe("next", () => {
  it("gives pending PRs in the order they were queued", async () => {
    const queue = await queueOf(ref(30), ref(10), ref(20));

    expect(queue.next()?.pr).toBe(30);
    await queue.markDone(30);
    expect(queue.next()?.pr).toBe(10);
  });

  it("gives the interrupted PR first", async () => {
    const queue = await queueOf(ref(1), ref(2));
    await queue.markStarted(2);

    expect((await NightQueue.load(file)).next()?.pr).toBe(2);
  });

  it("gives nothing once every PR is done or failed", async () => {
    const queue = await queueOf(ref(1), ref(2));
    await queue.markDone(1);
    await queue.markFailed(2, "no luck");

    expect(queue.next()).toBeUndefined();
  });
});

describe("add", () => {
  it("skips a PR that is done for the same head and main commits", async () => {
    const queue = await queueOf(ref(1));
    await queue.markDone(1);

    await queue.add([ref(1)]);

    expect(queue.next()).toBeUndefined();
  });

  it.each([
    ["its head", ref(1, "head-new")],
    ["main", ref(1, "head-1", "main-2")],
  ])("queues a done PR again when %s moved", async (_what, moved) => {
    const queue = await queueOf(ref(1));
    await queue.markStarted(1);
    await queue.markDone(1);

    await queue.add([moved]);

    expect(queue.entries).toHaveLength(1);
    expect(queue.next()).toMatchObject({ ...moved, status: "pending", attempts: 0 });
  });

  it("does not disturb a PR that is under way", async () => {
    const queue = await queueOf(ref(1));
    await queue.markStarted(1);

    await queue.add([ref(1)]);

    expect(queue.next()).toMatchObject({ status: "in_progress", attempts: 1 });
  });

  it("gives a failed PR another try", async () => {
    const queue = await queueOf(ref(1));
    await queue.markFailed(1, "no luck");

    await queue.add([ref(1)]);

    expect(queue.next()).toMatchObject({ pr: 1, status: "pending" });
    expect(queue.next()?.error).toBeUndefined();
  });
});

it("refuses to mark a PR that is not queued", async () => {
  const queue = await queueOf(ref(1));

  await expect(queue.markDone(99)).rejects.toThrow("PR 99 is not in the queue");
});
