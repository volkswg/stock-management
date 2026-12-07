import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";

const listen = async server => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
const stop = child => {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exiting = once(child, "exit");
  child.kill();
  return exiting;
};
test("only authenticated bounded images reach the gateway, and the daily quota persists across restart", async () => {
  const bridgeKey = "a".repeat(64), gatewayKey = "b".repeat(64);
  const temp = await mkdtemp(join(tmpdir(), "stock-movement-ai-"));
  const reserved = createServer();
  const port = await listen(reserved);
  await new Promise(resolve => reserved.close(resolve));
  const upstreamCalls = [];
  const upstream = createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/v1/chat/completions");
      assert.equal(req.headers.authorization, "Bearer " + gatewayKey);
      const parts = [];
      for await (const part of req) parts.push(part);
      const request = JSON.parse(Buffer.concat(parts));
      const origin = request.messages[1].content[1].image_url.url;
      assert.ok(origin.startsWith("data:image/png;base64,") ||
        origin === "https://drive.google.com/thumbnail?id=SyntheticId&sz=w800");
      assert.ok(request.max_tokens <= 400);
      upstreamCalls.push(request);
      const content = upstreamCalls.length === 1
        ? JSON.stringify({ code: "", terms: ["chair"] })
        : JSON.stringify({ ids: ["13", "999", "13"] });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 150, completion_tokens: 20 } }));
    } catch { res.writeHead(500); res.end(); }
  });
  const gateway = await listen(upstream);
  const env = {
    PATH: process.env.PATH, STOCK_MOVEMENT_AI_PORT: String(port), STOCK_MOVEMENT_AI_GATEWAY_PORT: String(gateway),
    STOCK_MOVEMENT_AI_DAILY_LIMIT: "2", STOCK_MOVEMENT_AI_MINUTE_LIMIT: "4",
    STOCK_MOVEMENT_AI_TOKEN_FILE: join(temp, "bridge"), STOCK_MOVEMENT_AI_GATEWAY_TOKEN_FILE: join(temp, "gateway"),
    STOCK_MOVEMENT_AI_QUOTA_DB: join(temp, "quota.sqlite"),
  };
  const start = async (overrides = {}) => {
    const child = spawn(process.execPath, ["tools/movement-ai-bridge.mjs"], { env: { ...env, ...overrides }, stdio: ["ignore", "pipe", "pipe"] });
    try { await Promise.race([
      once(child.stdout, "data"),
      once(child, "exit").then(() => { throw new Error("Movement bridge did not start"); }),
    ]); }
    catch (error) { await stop(child); throw error; }
    return child;
  };
  const challenge = "c".repeat(32);
  const post = (body, bearer = bridgeKey) => fetch(`http://127.0.0.1:${port}/movement-suggestions`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + bearer, "X-Stock-Movement-AI-Challenge": challenge },
    body: JSON.stringify(body),
  });
  let proc;
  try {
    await writeFile(env.STOCK_MOVEMENT_AI_TOKEN_FILE, bridgeKey, { mode: 0o600 });
    await writeFile(env.STOCK_MOVEMENT_AI_GATEWAY_TOKEN_FILE, gatewayKey, { mode: 0o600 });
    proc = await start();
    const input = { phase: "clues", photo: "/assets/movement-ai-uat/chair-red.png" };
    assert.equal((await post(input, "z")).status, 401);
    assert.equal((await post({ ...input, photo: "https://example.invalid/photo.png" })).status, 400);
    assert.equal((await post({ ...input, arbitrary: true })).status, 400);
    const clues = await post(input);
    assert.equal(clues.status, 200);
    assert.deepEqual(await clues.json(), { value: { code: "", terms: ["chair"] },
      usage: { inputTokens: 150, outputTokens: 20 }, phase: "clues", challenge, source: "stock-movement-bridge" });
    const rank = await post({ phase: "rank", photo: input.photo, candidates: [{ id: "13", label: "Red chair", photo: input.photo }] });
    assert.equal(rank.status, 200);
    assert.deepEqual((await rank.json()).value, ["13"]);
    assert.equal(upstreamCalls[1].messages[1].content.filter(part => part.type === "image_url").length, 2);
    await stop(proc);
    proc = await start();
    assert.equal((await post(input)).status, 429);
    assert.equal(upstreamCalls.length, 2);
    await stop(proc);
    proc = await start({ STOCK_MOVEMENT_AI_ENVIRONMENT: "production", STOCK_MOVEMENT_AI_QUOTA_DB: join(temp, "production-quota.sqlite") });
    assert.equal((await post(input)).status, 400, "Production must not accept synthetic fixture inputs");
    assert.equal((await post({ ...input, photo: "https://drive.google.com/thumbnail?id=SyntheticId&sz=w800" })).status, 502,
      "Synthetic provider returns a deliberately wrong JSON shape for the third call");
    assert.equal(upstreamCalls.length, 3, "Production quota does not draw from preview's exhausted ledger");
  } finally {
    if (proc) await stop(proc);
    await new Promise(resolve => upstream.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
