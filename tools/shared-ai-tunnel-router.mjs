import { createServer, request } from "node:http";

function reject(response, status, error) {
  if (response.destroyed) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ error }));
}

export function createSharedAiRouter({ namingPort = 8791, movementPort = 8793 } = {}) {
  const routes = new Map([
    ["/product-drafts/live", { port: namingPort, limit: 4096, challenge: "x-stock-name-challenge" }],
    ["/movement-suggestions", { port: movementPort, limit: 24_576, challenge: "x-stock-movement-ai-challenge", timeout: 53_000 }],
    ["/order-photo-search", { port: movementPort, limit: 720000, challenge: "x-stock-movement-ai-challenge" }],
  ]);

  return createServer({
    headersTimeout: 8_000,
    requestTimeout: 10_000,
    connectionsCheckingInterval: 1_000,
  }, async (incoming, response) => {
    const route = incoming.method === "POST" && routes.get(incoming.url);
    if (!route) return reject(response, 404, "not_found");
    const authorization = incoming.headers.authorization;
    if (!/^Bearer [a-f0-9]{64}$/.test(authorization ?? "")) return reject(response, 401, "unauthorized");

    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > route.limit) {
          response.setHeader("Connection", "close");
          return reject(response, 413, "too_large");
        }
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks, size);
    } catch {
      return reject(response, 400, "invalid_input");
    }
    if (response.destroyed) return;

    const headers = { authorization, "content-length": body.length };
    for (const header of ["content-type", route.challenge]) {
      const value = incoming.headers[header];
      if (typeof value === "string") headers[header] = value;
    }
    const upstream = request({
      hostname: "127.0.0.1",
      port: route.port,
      method: "POST",
      path: incoming.url,
      headers,
      timeout: route.timeout ?? 32_000,
    }, (reply) => {
      if (response.destroyed) {
        reply.destroy();
        return;
      }
      const replyHeaders = { "Content-Type": reply.headers["content-type"] ?? "application/json", "Cache-Control": "no-store" };
      if (typeof reply.headers["retry-after"] === "string") replyHeaders["Retry-After"] = reply.headers["retry-after"];
      response.writeHead(reply.statusCode ?? 502, replyHeaders);
      reply.once("error", () => reject(response, 502, "unavailable"));
      reply.pipe(response);
    });
    upstream.once("error", () => reject(response, 502, "unavailable"));
    upstream.once("timeout", () => {
      reject(response, 504, "unavailable");
      upstream.destroy();
    });
    response.once("close", () => { if (!response.writableFinished) upstream.destroy(); });
    upstream.end(body);
  });
}

if (import.meta.main) {
  createSharedAiRouter().listen(8794, "127.0.0.1", () => {
    console.log("Inventra AI router listening on loopback port 8794");
  });
}
