import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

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
  let engineStatus = 200;
  const upstream = createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/v1/chat/completions");
      assert.equal(req.headers.authorization, "Bearer " + gatewayKey);
      const parts = [];
      for await (const part of req) parts.push(part);
      const request = JSON.parse(Buffer.concat(parts));
      const origin = request.messages[1].content[1].image_url.url;
      assert.match(origin, /^data:image\/(png|jpeg);base64,/);
      assert.ok(request.max_tokens <= 400);
      upstreamCalls.push(request);
      if (engineStatus !== 200) {
        res.writeHead(engineStatus);
        res.end("Raw private provider content must not be forwarded");
        return;
      }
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
    const child = spawn(process.execPath, ["--import", join(temp, "fake-drive.mjs"), "tools/movement-ai-bridge.mjs"], { env: { ...env, ...overrides }, stdio: ["ignore", "pipe", "pipe"] });
    try { await Promise.race([
      once(child.stdout, "data"),
      once(child, "exit").then(() => { throw new Error("Movement bridge did not start"); }),
    ]); }
    catch (error) { await stop(child); throw error; }
    return child;
  };
  const challenge = "c".repeat(32);
  const post = (body, bearer = bridgeKey, route = "/movement-suggestions") => fetch(`http://127.0.0.1:${port}${route}`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + bearer, "X-Stock-Movement-AI-Challenge": challenge },
    body: JSON.stringify(body),
  });
  let proc;
  try {
    await writeFile(env.STOCK_MOVEMENT_AI_TOKEN_FILE, bridgeKey, { mode: 0o600 });
    await writeFile(env.STOCK_MOVEMENT_AI_GATEWAY_TOKEN_FILE, gatewayKey, { mode: 0o600 });
    await writeFile(join(temp, "fake-drive.mjs"), `
      const original = globalThis.fetch;
      let retryCount=0;
      const png=Uint8Array.from([137,80,78,71,13,10,26,10,0]);
      globalThis.fetch=(input,init)=>{
        const url=new URL(input);
        if(url.origin===${JSON.stringify("http://127.0.0.1:"+gateway)})return original(input,init);
        if(url.origin!=="https://drive.google.com")throw new Error("No real network in the bridge test");
        const name=url.searchParams.get("id");
        if(name==="Unavailable")return Promise.reject(new DOMException("Synthetic timeout","TimeoutError"));
        if(name==="Transient"&&retryCount++===0)return Promise.resolve(new Response(null,{status:503}));
        return Promise.resolve(new Response(png,{headers:{"Content-Type":"image/png"}}));
      };
    `);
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
    const missing = await post({ ...input, photo: "https://drive.google.com/thumbnail?id=Unavailable&sz=w800" });
    assert.equal(missing.status, 504);
    assert.deepEqual(await missing.json(), { phase: "clues", challenge, source: "stock-movement-bridge",
      error: "photo_download_timeout", photoKind: "movement" });
    assert.equal(upstreamCalls.length, 2, "Failed downloads never enter the engine");
    const productionQuota = new DatabaseSync(join(temp, "production-quota.sqlite"), { readOnly: true });
    try { assert.equal(productionQuota.prepare("SELECT count(*) n FROM movement_ai_quota").get().n, 0); }
    finally { productionQuota.close(); }
    const transient = await post({ ...input, photo: "https://drive.google.com/thumbnail?id=Transient&sz=w800" });
    assert.equal(transient.status, 502, "Synthetic provider deliberately returns a wrong JSON shape");
    assert.deepEqual(await transient.json(), { phase: "clues", challenge, source: "stock-movement-bridge", error: "engine_response_invalid" });
    assert.equal(upstreamCalls.length, 3, "Retrying Drive triggers one engine call, not two");
    const badReference = await post({ phase: "rank", photo: "https://drive.google.com/thumbnail?id=Transient&sz=w800",
      candidates: [{ id: "13", label: "Chair", photo: "https://drive.google.com/thumbnail?id=Unavailable&sz=w400" }] });
    assert.equal(badReference.status, 504);
    assert.equal((await badReference.json()).photoKind, "reference");
    assert.equal(upstreamCalls.length, 3, "A failed rank photo never reaches the engine nor uses a slot");
    engineStatus = 400;
    const rejected = await post({ ...input, photo: "https://drive.google.com/thumbnail?id=Transient&sz=w800" });
    assert.equal(rejected.status, 502);
    assert.deepEqual(await rejected.json(), { phase: "clues", challenge, source: "stock-movement-bridge", error: "engine_rejected", engineHttpStatus: 400 });
    assert.equal(upstreamCalls.length, 4, "Do not retry a rejected engine call");
    await stop(proc);
    engineStatus = 200;
    upstreamCalls.length = 0;
    const nativeTool = join(temp, "fake-native-index");
    const index = join(temp, "fake-index");
    const likely = { orderId: "ORDER-VISUAL", itemId: "51", imageUrl: "https://drive.google.com/file/d/Synthetic/view", distance: 0.7 };
    await writeFile(index, "");
    await writeFile(nativeTool,
      `#!${process.execPath}
process.stdin.resume();
process.stdin.on("end", () => console.log(${JSON.stringify(JSON.stringify([likely]))}));
`,
      { mode: 0o700 });
    proc = await start({
      STOCK_MOVEMENT_AI_ENVIRONMENT: "production", STOCK_MOVEMENT_AI_QUOTA_DB: join(temp, "order-search-quota.sqlite"),
      STOCK_ORDER_PHOTO_INDEX_TOOL: nativeTool, STOCK_ORDER_PHOTO_INDEX_PATH: index,
    });
    const upload = {phase:"clues",photo:"data:image/jpeg;base64,"+Buffer.from([255,216,255,224,255,217]).toString("base64")};
    assert.equal((await post(upload, "wrong", "/order-photo-search")).status, 401);
    assert.equal((await post(upload)).status, 400);
    const orderClues = await post(upload, bridgeKey, "/order-photo-search");
    assert.equal(orderClues.status, 200);
    assert.deepEqual((await orderClues.json()).value, {code:"",terms:["chair"]});
    assert.equal(upstreamCalls[0].messages[1].content[1].image_url.url, upload.photo);
    const visual = { ...upload, phase: "visual" };
    assert.equal((await post(visual, "wrong", "/order-photo-search")).status, 401);
    assert.equal((await post(visual)).status, 400);
    assert.equal((await post({ ...visual, arbitrary: true }, bridgeKey, "/order-photo-search")).status, 400);
    const similar = await post(visual, bridgeKey, "/order-photo-search");
    assert.equal(similar.status, 200);
    assert.deepEqual(await similar.json(), { value: [likely], phase: "visual", challenge, source: "stock-movement-bridge" });
    assert.equal(upstreamCalls.length, 1, "Visual search does not use the model");
    const orderQuota = new DatabaseSync(join(temp, "order-search-quota.sqlite"), { readOnly: true });
    try { assert.equal(orderQuota.prepare("SELECT calls FROM movement_ai_quota").get().calls, 1); }
    finally { orderQuota.close(); }
  } finally {
    if (proc) await stop(proc);
    await new Promise(resolve => upstream.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
