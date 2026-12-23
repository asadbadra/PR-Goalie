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
    expect(await queue.next()).toBeUndefined();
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
    expect((await reloaded.next())?.pr).toBe(2);

    await reloaded.markStarted(2);
    expect(await (await NightQueue.load(file)).next()).toMatchObject({ pr: 2, status: "in_progress" });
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

    expect((await queue.next())?.pr).toBe(30);
    await queue.markDone(30);
    expect((await queue.next())?.pr).toBe(10);
  });

  it("gives the interrupted PR first", async () => {
    const queue = await queueOf(ref(1), ref(2));
    await queue.markStarted(2);

    expect((await (await NightQueue.load(file)).next())?.pr).toBe(2);
  });

  it("gives nothing once every PR is done or failed", async () => {
    const queue = await queueOf(ref(1), ref(2));
    await queue.markDone(1);
    await queue.markFailed(2, "no luck");

    expect(await queue.next()).toBeUndefined();
  });
});

describe("attempt limit", () => {
  /** One run of the program that takes the next PR, starts it, and is killed. */
  async function runAndCrash(maxAttempts?: number): Promise<number | undefined> {
    const queue = await NightQueue.load(file, { maxAttempts });
    const entry = await queue.next();
    if (entry) await queue.markStarted(entry.pr);
    return entry?.pr;
  }

  it("gives up on a PR that crashes every run, and moves on to the next", async () => {
    await queueOf(ref(1), ref(2));

    const started = [];
    for (let run = 0; run < 8; run += 1) started.push(await runAndCrash());

    expect(started).toEqual([1, 1, 1, 2, 2, 2, undefined, undefined]);
    const { entries } = await NightQueue.load(file);
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        status: "failed",
        attempts: 3,
        error: "gave up after 3 attempts",
      });
      expect(entry.finishedAt).toBeDefined();
    }
  });

  it("takes the limit from maxAttempts", async () => {
    await queueOf(ref(1));

    expect(await runAndCrash(2)).toBe(1);
    expect(await runAndCrash(2)).toBe(1);
    expect(await runAndCrash(2)).toBeUndefined();
    expect((await NightQueue.load(file)).entries[0]?.error).toBe("gave up after 2 attempts");
  });

  it("stays given up when the same PR is queued again after a restart", async () => {
    await queueOf(ref(1));
    for (let run = 0; run < 4; run += 1) await runAndCrash();

    const restarted = await queueOf(ref(1));

    expect(await restarted.next()).toBeUndefined();
  });
});

describe("add", () => {
  it("skips a PR that is done for the same head and main commits", async () => {
    const queue = await queueOf(ref(1));
    await queue.markDone(1);

    await queue.add([ref(1)]);

    expect(await queue.next()).toBeUndefined();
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
    expect(await queue.next()).toMatchObject({ ...moved, status: "pending", attempts: 0 });
  });

  it("does not disturb a PR that is under way", async () => {
    const queue = await queueOf(ref(1));
    await queue.markStarted(1);

    await queue.add([ref(1)]);

    expect(await queue.next()).toMatchObject({ status: "in_progress", attempts: 1 });
  });

  it("saves the title, and takes a new one without disturbing the PR", async () => {
    const queue = await queueOf({ ...ref(1), title: "First" }, ref(2));
    await queue.markStarted(1);

    await queue.add([{ ...ref(1), title: "Renamed" }, ref(2)]);

    expect(queue.entries[0]).toMatchObject({ title: "Renamed", status: "in_progress", attempts: 1 });
    expect(queue.entries[1]).not.toHaveProperty("title");
    const again = await NightQueue.load(file);
    expect(again.entries.map(({ title }) => title)).toEqual(["Renamed", undefined]);
  });

  it("moves a deferred PR to the back, and gives back the attempt of one that was under way", async () => {
    const queue = await queueOf(ref(1), ref(2), ref(3));
    await queue.markStarted(1);
    await queue.defer(1);
    expect(queue.entries.map(({ pr, status, attempts }) => [pr, status, attempts])).toEqual([
      [2, "pending", 0], [3, "pending", 0], [1, "pending", 0],
    ]);
    await queue.defer(2);
    expect(queue.entries.map(({ pr }) => pr)).toEqual([3, 1, 2]);
    expect((await queue.next())?.pr).toBe(3);
    await expect(queue.defer(9)).rejects.toThrow("not in the queue");
  });

  it("leaves a failed PR alone while its commits are unchanged", async () => {
    const queue = await queueOf(ref(1));
    await queue.markFailed(1, "no luck");

    await queue.add([ref(1)]);

    expect(await queue.next()).toBeUndefined();
    expect(queue.entries[0]).toMatchObject({ status: "failed", error: "no luck" });
  });

  it.each([
    ["its head moved", ref(1, "head-new"), {}],
    ["main moved", ref(1, "head-1", "main-2"), {}],
    ["retryFailed is set", ref(1), { retryFailed: true }],
  ])("queues a failed PR again when %s", async (_why, again, options) => {
    const queue = await queueOf(ref(1));
    await queue.markStarted(1);
    await queue.markFailed(1, "no luck");

    await queue.add([again], options);

    expect(await queue.next()).toMatchObject({ ...again, status: "pending", attempts: 0 });
    expect((await queue.next())?.error).toBeUndefined();
  });
});

it("refuses to mark a PR that is not queued", async () => {
  const queue = await queueOf(ref(1));

  await expect(queue.markDone(99)).rejects.toThrow("PR 99 is not in the queue");
});
