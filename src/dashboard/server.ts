import { createServer, type Server } from "node:http";
import type { Reply } from "./handler.js";

/** The only code that touches a socket. It has no logic of its own. */
export function startServer(
  port: number,
  respond: (method: string, url: string) => Promise<Reply>,
): Promise<Server> {
  const server = createServer((request, response) => {
    void respond(request.method ?? "GET", request.url ?? "/").then(({ status, contentType, body }) => {
      response.writeHead(status, {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; img-src 'self'",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(body);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
