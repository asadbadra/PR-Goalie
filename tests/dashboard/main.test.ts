import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({
  handler: undefined as undefined | ((req: unknown, res: unknown) => void),
  failWith: undefined as undefined | Error,
}));
const listen = vi.hoisted(() => vi.fn());
vi.mock("node:http", () => ({
  createServer: (handler: (req: unknown, res: unknown) => void) => {
    http.handler = handler;
    const server = Object.assign(new EventEmitter(), {
      listen: (...args: unknown[]) => {
        listen(...args);
        const failure = http.failWith;
        if (failure) queueMicrotask(() => server.emit("error", failure));
        else (args.at(-1) as () => void)();
      },
    });
    return server;
  },
}));

const { main, parseDashboardArgs, USAGE } = await import("../../src/dashboard/main.js");
const { startServer } = await import("../../src/dashboard/server.js");

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  http.failWith = undefined;
});

describe("parseDashboardArgs", () => {
  it("has defaults", () => {
    expect(parseDashboardArgs([])).toEqual({ run: undefined, port: 4317, hours: 6, help: false });
  });

  it("reads every option", () => {
    expect(parseDashboardArgs(["--run", "runs/x", "--port", "8080", "--hours", "1.5", "--help"])).toEqual({
      run: "runs/x", port: 8080, hours: 1.5, help: true,
    });
  });

  it.each([
    [["--port", "0"], "--port"],
    [["--port", "70000"], "--port"],
    [["--port", "abc"], "--port"],
    [["--hours", "-1"], "--hours"],
    [["--hours", "0"], "--hours"],
    [["--nope"], "--nope"],
  ])("rejects %j", (args, message) => {
    expect(() => parseDashboardArgs(args)).toThrow(message);
  });
});

describe("main", () => {
  it("prints the usage for --help, and for a mistake", async () => {
    expect(await main(["--help"])).toBe(0);
    expect(console.log).toHaveBeenCalledWith(USAGE);
    expect(USAGE).toContain("--port");
    expect(await main(["--port", "x"])).toBe(1);
    expect(vi.mocked(console.error).mock.calls[0]?.[0]).toContain("Usage:");
    expect(listen).not.toHaveBeenCalled();
  });

  it("listens at 127.0.0.1 only and prints one line with the address", async () => {
    expect(await main(["--run", "/nowhere/runs/2026-12-21", "--port", "4999"])).toBeUndefined();
    expect(listen.mock.calls[0]?.slice(0, 2)).toEqual([4999, "127.0.0.1"]);
    expect(console.log).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.log).mock.calls[0]?.[0]).toBe(
      "Dashboard for /nowhere/runs/2026-12-21: open http://127.0.0.1:4999",
    );
  });
});

describe("main, serving", () => {
  it("serves the page files that the build copies, and refuses everything else", async () => {
    await main(["--run", "/nowhere/runs/2026-12-21"]);
    const ask = async (method: string, url: string) => {
      const response = { writeHead: vi.fn(), end: vi.fn() };
      http.handler?.({ method, url }, response);
      await vi.waitFor(() => expect(response.end).toHaveBeenCalled());
      return { status: response.writeHead.mock.calls[0]?.[0], body: String(response.end.mock.calls[0]?.[0]) };
    };
    expect(await ask("GET", "/")).toMatchObject({ status: 200, body: expect.stringContaining("<title>") });
    expect(await ask("GET", "/app.js")).toMatchObject({ status: 200, body: expect.stringContaining("textContent") });
    // A badge with nothing to say is hidden, and the design's display rules must not show it anyway.
    expect((await ask("GET", "/app.css")).body).toContain("[hidden] { display: none !important; }");
    const page = (await ask("GET", "/")).body;
    expect(page).toMatch(/id="stageBadge" hidden/);
    expect(page).toMatch(/id="inspBadge" hidden/);
    // The morning report: a button beside the status pill, and a dialog that the script fills in.
    expect(page).toMatch(/id="statusPill"[\s\S]*id="btnReport"[^>]*aria-haspopup="dialog"/);
    expect(page).toMatch(/<dialog class="report" id="reportDialog"/);
    expect(await ask("GET", "/app.js")).toMatchObject({ body: expect.not.stringContaining("base64") });
    // The page code has no test rig, so its deep-link guard and the clamped count-up are checked in the source.
    const script = (await ask("GET", "/app.js")).body;
    expect(script).toMatch(/ASKED_FOR_A_VIEW[\s\S]*asked\.has\("pr"\) \|\| asked\.has\("tab"\)/);
    expect(script).toMatch(/if \(ASKED_FOR_A_VIEW\) return;/);
    expect(script).toContain("Math.max(0, Math.min(1, (now - start) / 700))");
    for (const bee of ["queen", "scout", "nurse", "builder", "guard", "dancer"]) {
      const response = { writeHead: vi.fn(), end: vi.fn() };
      http.handler?.({ method: "GET", url: `/bees/${bee}.png` }, response);
      await vi.waitFor(() => expect(response.end).toHaveBeenCalled());
      const bytes = response.end.mock.calls[0]?.[0] as Uint8Array;
      expect(response.writeHead.mock.calls[0]?.[0]).toBe(200);
      expect([...bytes.subarray(0, 4)]).toEqual([137, 80, 78, 71]);
    }
    expect((await ask("GET", "/bees/../app.js")).status).toBe(404);
    expect(await ask("POST", "/")).toMatchObject({ status: 405 });
    const snapshot = JSON.parse((await ask("GET", "/api/snapshot")).body) as { night: { status: string } };
    expect(snapshot.night.status).toBe("stale");
  });

  it("serves the night's report.md once it exists", async () => {
    const run = mkdtempSync(join(tmpdir(), "goalie-report-"));
    try {
      await main(["--run", run]);
      const ask = async () => {
        const response = { writeHead: vi.fn(), end: vi.fn() };
        http.handler?.({ method: "GET", url: "/report.md" }, response);
        await vi.waitFor(() => expect(response.end).toHaveBeenCalled());
        return { status: response.writeHead.mock.calls[0]?.[0], body: String(response.end.mock.calls[0]?.[0]) };
      };
      expect((await ask()).status).toBe(404);
      writeFileSync(join(run, "report.md"), "# The night\n");
      expect(await ask()).toEqual({ status: 200, body: "# The night\n" });
    } finally {
      rmSync(run, { recursive: true, force: true });
    }
  });

  it("says so, and exits with 1, when it cannot listen", async () => {
    http.failWith = new Error("listen EADDRINUSE");
    expect(await main(["--port", "4317"])).toBe(1);
    expect(vi.mocked(console.error).mock.calls[0]?.[0]).toContain("could not start: listen EADDRINUSE");
    expect(console.log).not.toHaveBeenCalled();
  });
});

describe("startServer", () => {
  it("answers each request with what the handler returned, and no more", async () => {
    await startServer(1, async () => ({ status: 404, contentType: "text/plain", body: "Not found.\n" }));
    const response = { writeHead: vi.fn(), end: vi.fn() };
    http.handler?.({ method: "GET", url: "/x" }, response);
    await vi.waitFor(() => expect(response.end).toHaveBeenCalledWith("Not found.\n"));
    expect(response.writeHead.mock.calls[0]?.[0]).toBe(404);
    expect(response.writeHead.mock.calls[0]?.[1]).toMatchObject({
      "Content-Type": "text/plain",
      "Cache-Control": "no-store",
    });
  });
});
