import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createSharedAiRouter } from "./shared-ai-tunnel-router.mjs";

async function listen(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server.address().port;
}

test("routes each request and preserves the bridge's feature-specific checks and response", async t => {
  const naming = {
    path: "/product-drafts/live",
    authorization: "Bearer " + "a".repeat(64),
    header: "x-stock-name-challenge",
    challenge: "1".repeat(32),
    body: JSON.stringify({ details: "watering can" }),
    result: { suggestion: "บัวรดน้ำสีแดง" },
  };
  const maximumPhoto = width => `https://drive.google.com/thumbnail?id=${"a".repeat(200)}&sz=w${width}&resourcekey=${"b".repeat(200)}`;
  const movement = {
    path: "/movement-suggestions",
    authorization: "Bearer " + "b".repeat(64),
    header: "x-stock-movement-ai-challenge",
    challenge: "2".repeat(32),
    body: JSON.stringify({
      phase: "movement-catalog",
      references: [maximumPhoto(800), maximumPhoto(400), maximumPhoto(400)],
      candidates: Array(100).fill(maximumPhoto(240)),
    }),
    result: { value: { terms: ["watering can"] } },
  };
  const forwarded = [];
  function bridge(expected) {
    return createServer(async (req, res) => {
      if (req.headers.authorization !== expected.authorization) {
        res.writeHead(401).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      forwarded.push({
        path: req.url,
        challenge: req.headers[expected.header],
        contentType: req.headers["content-type"],
        cookies: req.headers.cookie,
        unexpectedChallenge: req.headers[expected === naming ? movement.header : naming.header],
        body: Buffer.concat(chunks).toString(),
      });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(expected.result));
    });
  }
  const namingPort = await listen(t, bridge(naming));
  const movementPort = await listen(t, bridge(movement));
  const router = await listen(t, createSharedAiRouter({ namingPort, movementPort }));
  const origin = `http://127.0.0.1:${router}`;

  for (const [feature, other] of [[naming, movement], [movement, naming]]) {
    const send = authorization => fetch(origin + feature.path, {
      method: "POST",
      headers: {
        authorization,
        [feature.header]: feature.challenge,
        [other.header]: other.challenge,
        "content-type": "application/json",
        cookie: "example=private",
      },
      body: feature.body,
    });
    const result = await send(feature.authorization);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(await result.json(), feature.result);
    assert.equal((await send(other.authorization)).status, 401);
  }
  assert.deepEqual(forwarded, [naming, movement].map(feature => ({
    path: feature.path,
    challenge: feature.challenge,
    contentType: "application/json",
    cookies: undefined,
    unexpectedChallenge: undefined,
    body: feature.body,
  })));
});

test("rejects unrecognized routes, missing authorization and oversized requests before forwarding", async t => {
  let forwarded = 0;
  const upstream = await listen(t, createServer((req, res) => {
    forwarded++;
    res.writeHead(500).end();
  }));
  const router = await listen(t, createSharedAiRouter({ namingPort: upstream, movementPort: upstream }));
  const origin = `http://127.0.0.1:${router}`;
  const headers = { authorization: "Bearer " + "a".repeat(64) };
  assert.equal((await fetch(origin + "/product-drafts/live")).status, 404);
  assert.equal((await fetch(origin + "/v1/chat/completions", { method: "POST", headers })).status, 404);
  for (const [path, limit] of [["/product-drafts/live", 4096], ["/movement-suggestions", 49_152]]) {
    assert.equal((await fetch(origin + path + "?extra=1", { method: "POST", headers })).status, 404);
    assert.equal((await fetch(origin + path, { method: "POST" })).status, 401);
    assert.equal((await fetch(origin + path, {
      method: "POST",
      headers,
      body: "x".repeat(limit + 1),
    })).status, 413);
  }
  assert.equal(forwarded, 0);
});
