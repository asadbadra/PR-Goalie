import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ handler: undefined as undefined | ((req: unknown, res: unknown) => void) }));
const listen = vi.hoisted(() => vi.fn());
vi.mock("node:http", () => ({
  createServer: (handler: (req: unknown, res: unknown) => void) => {
    http.handler = handler;
    const server = Object.assign(new EventEmitter(), {
      listen: (...args: unknown[]) => {
        listen(...args);
        const callback = args.at(-1) as () => void;
        callback();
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
afterEach(() => vi.restoreAllMocks());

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
