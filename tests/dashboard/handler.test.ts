import { describe, expect, it, vi } from "vitest";
import { handleRequest, type HandlerDeps, redactAll } from "../../src/dashboard/handler.js";
import { createRedactor } from "../../src/tools/redact.js";

const files: Record<string, string> = {
  "index.html": "<html></html>",
  "app.js": "draw();",
  "app.css": "body {}",
};

function deps(snapshot: HandlerDeps["snapshot"] = async () => ({ ok: true })): HandlerDeps {
  return {
    snapshot,
    readPublic: (name) => files[name],
    redact: createRedactor({ MY_TOKEN: "hunter2-hunter2" }),
  };
}

describe("handleRequest", () => {
  it.each([
    ["/", "text/html; charset=utf-8", "<html></html>"],
    ["/app.js", "text/javascript; charset=utf-8", "draw();"],
    ["/app.css", "text/css; charset=utf-8", "body {}"],
    ["/?again=1", "text/html; charset=utf-8", "<html></html>"],
  ])("serves %s", async (url, contentType, body) => {
    expect(await handleRequest("GET", url, deps())).toEqual({ status: 200, contentType, body });
  });

  it("serves the snapshot as JSON", async () => {
    const reply = await handleRequest("GET", "/api/snapshot?x=1", deps());
    expect(reply).toEqual({
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: '{"ok":true}',
    });
  });

  it.each(["/nope", "/app.js/", "/api", "/api/snapshot/x", "/../package.json", "/index.html", "/constructor", "/__proto__"])(
    "answers 404 for %s",
    async (url) => {
      expect((await handleRequest("GET", url, deps())).status).toBe(404);
    },
  );

  it("serves the night's report, redacted, once it exists", async () => {
    const withReport = { ...deps(), readReport: () => "# Report\nhunter2-hunter2\n" };
    expect(await handleRequest("GET", "/report.md", withReport)).toEqual({
      status: 200,
      contentType: "text/markdown; charset=utf-8",
      body: "# Report\n***\n",
    });
    expect((await handleRequest("GET", "/report.md", deps())).status).toBe(404);
    expect((await handleRequest("GET", "/report.md", { ...deps(), readReport: () => undefined })).status).toBe(404);
  });

  it("answers 404 when a file of the page is missing", async () => {
    const none = { ...deps(), readPublic: () => undefined };
    expect((await handleRequest("GET", "/", none)).status).toBe(404);
  });

  it.each(["POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "get"])(
    "allows only GET, not %s",
    async (method) => {
      const snapshot = vi.fn(async () => ({}));
      for (const url of ["/", "/api/snapshot", "/nope"]) {
        expect((await handleRequest(method, url, deps(snapshot))).status).toBe(405);
      }
      expect(snapshot).not.toHaveBeenCalled();
    },
  );

  it("redacts a secret that the log or the night's files hold", async () => {
    const token = `ghp_${"a".repeat(36)}`;
    const snapshot = async () => ({
      logTail: [`2026-12-21T21:00:00+00:00 note="pushed with hunter2-hunter2"`, `url https://me:pass@example.com/x ${token}`],
      blocked: [{ reason: `Tirion said ${token}`, nested: { more: ["hunter2-hunter2"] } }],
      count: 3,
    });
    const { body } = await handleRequest("GET", "/api/snapshot", deps(snapshot));
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain(token);
    expect(body).not.toContain("me:pass");
    expect(JSON.parse(body)).toMatchObject({
      logTail: [expect.stringContaining("pushed with ***"), expect.stringContaining("https://***@example.com/x ***")],
      count: 3,
    });
  });

  it("gives no detail when the snapshot cannot be made", async () => {
    const failing = async () => {
      throw new Error("EACCES: /home/me/secret-folder");
    };
    const reply = await handleRequest("GET", "/api/snapshot", deps(failing));
    expect(reply.status).toBe(500);
    expect(reply.body).not.toContain("secret-folder");
  });
});

describe("redactAll", () => {
  it("leaves numbers, booleans and null as they are", () => {
    const redact = (text: string) => text.toUpperCase();
    expect(redactAll({ a: [1, true, null, "x"], b: { c: "y" } }, redact)).toEqual({
      a: [1, true, null, "X"],
      b: { c: "Y" },
    });
  });
});
