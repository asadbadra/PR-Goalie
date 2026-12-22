import type { Redact } from "../tools/redact.js";

export interface Reply {
  status: number;
  contentType: string;
  /** Text, or the bytes of a picture. */
  body: string | Uint8Array;
}

export interface HandlerDeps {
  snapshot: () => Promise<unknown>;
  /** The text of a file of the page. */
  readPublic: (name: string) => string | undefined;
  /** The bytes of one of the six bee pictures. Only names from BEES are ever asked for. */
  readBee?: (name: string) => Uint8Array | undefined;
  /** The night's report.md, when it exists. */
  readReport?: () => string | undefined;
  redact: Redact;
}

const PAGE_FILES: Record<string, { file: string; contentType: string }> = {
  "/": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", contentType: "text/javascript; charset=utf-8" },
  "/app.css": { file: "app.css", contentType: "text/css; charset=utf-8" },
};

/** The only pictures served. A name is matched whole, so no path can reach another file. */
export const BEES = ["queen", "scout", "nurse", "builder", "guard", "dancer"] as const;
const BEE_PATH = /^\/bees\/([a-z]+)\.png$/;

const text = (status: number, body: string): Reply => ({
  status,
  contentType: "text/plain; charset=utf-8",
  body,
});

/** Every string in a value, redacted. Nothing leaves the server without passing through this. */
export function redactAll(value: unknown, redact: Redact): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redactAll(item, redact));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactAll(item, redact)]),
    );
  }
  return value;
}

/** What to answer to one request. Only GET, and only the page, its pictures, the snapshot and the report. */
export async function handleRequest(method: string, url: string, deps: HandlerDeps): Promise<Reply> {
  if (method !== "GET") return text(405, "Only GET is allowed.\n");
  const path = url.split("?")[0] ?? "/";

  if (path === "/api/snapshot") {
    try {
      const body = JSON.stringify(redactAll(await deps.snapshot(), deps.redact));
      return { status: 200, contentType: "application/json; charset=utf-8", body };
    } catch {
      // What went wrong may name a file, so the page gets no detail.
      return text(500, "The snapshot could not be made.\n");
    }
  }
  if (path === "/report.md") {
    const report = deps.readReport?.();
    if (report === undefined) return text(404, "There is no report yet.\n");
    return { status: 200, contentType: "text/markdown; charset=utf-8", body: deps.redact(report) };
  }
  const bee = BEE_PATH.exec(path)?.[1];
  if (bee !== undefined) {
    const known = (BEES as readonly string[]).includes(bee);
    const picture = known ? deps.readBee?.(bee) : undefined;
    if (picture === undefined) return text(404, "Not found.\n");
    return { status: 200, contentType: "image/png", body: picture };
  }
  const page = Object.hasOwn(PAGE_FILES, path) ? PAGE_FILES[path] : undefined;
  const body = page && deps.readPublic(page.file);
  if (page === undefined || body === undefined) return text(404, "Not found.\n");
  return { status: 200, contentType: page.contentType, body };
}
