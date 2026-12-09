import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

test("the bridge forwards the Thai image prompt and persists its quota across restarts", { timeout: 15_000 }, async () => {
  const work = await mkdtemp(join(tmpdir(), "stock-name-bridge-"));
  const bridgeToken = "a".repeat(64);
  const gatewayToken = "b".repeat(64);
  const calls = [];
  const gateway = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ path: request.url, auth: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: "บัวรดน้ำสีแดง" } }] }));
  });
  let bridge;
  async function stop() {
    if (!bridge || bridge.exitCode !== null || bridge.signalCode !== null) return;
    const done = once(bridge, "exit");
    bridge.kill();
    await done;
  }
  try {
    const gatewayPort = await listen(gateway);
    const placeholder = createServer();
    const bridgePort = await listen(placeholder);
    await new Promise(resolve => placeholder.close(resolve));
    const connectorFile = join(work, "connector-token");
    const gatewayFile = join(work, "gateway-token");
    await Promise.all([
      writeFile(connectorFile, bridgeToken, { mode: 0o600 }),
      writeFile(gatewayFile, gatewayToken, { mode: 0o600 }),
    ]);
    const family = {
      AI_PRODUCT_NAME_BRIDGE_PORT: String(bridgePort), AI_PRODUCT_NAME_GATEWAY_PORT: String(gatewayPort),
      AI_PRODUCT_NAME_BRIDGE_TOKEN_FILE: connectorFile, AI_PRODUCT_NAME_GATEWAY_TOKEN_FILE: gatewayFile,
      AI_PRODUCT_NAME_QUOTA_DB: join(work, "quota.sqlite"), AI_PRODUCT_NAME_DAILY_LIMIT: "1",
    };
    const legacy = Object.fromEntries(Object.entries(family).map(([key, value]) =>
      [key.replace(/^AI_PRODUCT_NAME_/, "STOCK_AI_"), value]));
    const start = async env => {
      bridge = spawn(process.execPath, [fileURLToPath(new URL("./product-name-bridge.mjs", import.meta.url))], {
        env,
        stdio: ["ignore", "pipe", "inherit"],
      });
      await Promise.race([
        once(bridge.stdout, "data").then(([buffer]) => assert.match(String(buffer), /product_name_bridge_listening/)),
        once(bridge, "exit").then(([code]) => assert.fail(`Bridge exited with ${code}`)),
      ]);
    };

    const photo = "https://drive.google.com/thumbnail?id=synthetic_watering_can&sz=w800";
    const challenge = "1".repeat(32);
    const send = (imageUrl, token = bridgeToken) => fetch(`http://127.0.0.1:${bridgePort}/product-drafts/live`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Stock-Name-Challenge": challenge },
      body: JSON.stringify({ details: "", imageUrl }),
      signal: AbortSignal.timeout(3000),
    });

    await start(legacy);
    assert.equal((await send(photo, gatewayToken)).status, 401);
    assert.equal((await send("https://example.net/picture.png")).status, 422);
    assert.equal(calls.length, 0);
    const response = await send(photo);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { suggestion: "บัวรดน้ำสีแดง", source: "stock-name-bridge", challenge, usedPhoto: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, "/v1/chat/completions");
    assert.equal(calls[0].auth, `Bearer ${gatewayToken}`);
    assert.match(calls[0].body.messages[0].content, /in Thai/);
    assert.deepEqual(calls[0].body.messages[1].content[1], { type: "image_url", image_url: { url: photo } });
    await stop();
    await start({ ...legacy, STOCK_AI_DAILY_LIMIT: "5", ...family });
    assert.equal((await send(photo)).status, 429);
    assert.equal(calls.length, 1);
  } finally {
    await stop();
    await new Promise(resolve => gateway.close(resolve));
    await rm(work, { recursive: true, force: true });
  }
});
