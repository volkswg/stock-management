import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { refreshOrderPhotoCatalog, refreshPhotoCatalog } from "./order-photo-catalog.mjs";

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
      assert.ok(request.max_tokens <= 4096);
      upstreamCalls.push(request);
      if (engineStatus !== 200) {
        res.writeHead(engineStatus);
        res.end("Raw private provider content must not be forwarded");
        return;
      }
      const productCatalog = request.messages[0].content.includes("Product Master reference photos");
      const movementCatalog = request.messages[0].content.includes("unlinked movement items");
      const catalog = request.messages[0].content.includes("Examine every tile");
      if (catalog && !productCatalog && !movementCatalog && request.model !== "openclaw/main") {
        res.writeHead(400).end("Explicit agent selection is required.");
        return;
      }
      const partsCount = request.messages[1].content.filter(part => part.type === "image_url").length;
      const checkingMore = request.messages[0].content.includes("Skip these previously reviewed tile IDs");
      const content = movementCatalog
        ? JSON.stringify({ matches: [{ id: "1", score: 70 }, { id: "2", score: 98 }, { id: "3", score: 95 },
          { id: "100", score: 99 }, { id: "999", score: 100 }] })
        : checkingMore
        ? JSON.stringify({ matches: [{ id: "1", score: 99 }, { id: "2", score: 92 }, { id: "8", score: 84 }] })
        : productCatalog
        ? JSON.stringify({ matches: partsCount === 8
          ? [{ id: "1", score: 80 }, { id: "4", score: 88 }, { id: "2", score: 95 }, { id: "3", score: 20 }, { id: "999", score: 100 }]
          : [{ id: "8", score: 82 }] })
        : catalog
        ? JSON.stringify({ ids: partsCount === 8 ? ["1", "999"] : ["8", "8"] })
        : upstreamCalls.length === 1
          ? JSON.stringify({ code: "", terms: ["chair"] })
          : JSON.stringify({ ids: ["13", "999", "13"] });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 150, completion_tokens: 20 } }));
    } catch { res.writeHead(500); res.end(); }
  });
  const gateway = await listen(upstream);
  const env = {
    PATH: process.env.PATH, AI_MOVEMENT_BRIDGE_PORT: String(port), AI_MOVEMENT_GATEWAY_PORT: String(gateway),
    AI_MOVEMENT_DAILY_LIMIT: "2", AI_MOVEMENT_MINUTE_LIMIT: "4",
    AI_MOVEMENT_BRIDGE_TOKEN_FILE: join(temp, "bridge"), AI_MOVEMENT_GATEWAY_TOKEN_FILE: join(temp, "gateway"),
    AI_MOVEMENT_QUOTA_DB: join(temp, "quota.sqlite"),
  };
  const start = async (overrides = {}, bridgeSettings = env) => {
    const child = spawn(process.execPath, ["tools/movement-ai-bridge.mjs"], {
      env: { ...bridgeSettings, ...overrides, NODE_OPTIONS: "--import=" + join(temp, "fake-drive.mjs") },
      stdio: ["ignore", "pipe", "pipe"],
    });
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
    await writeFile(env.AI_MOVEMENT_BRIDGE_TOKEN_FILE, bridgeKey, { mode: 0o600 });
    await writeFile(env.AI_MOVEMENT_GATEWAY_TOKEN_FILE, gatewayKey, { mode: 0o600 });
    await writeFile(join(temp, "fake-drive.mjs"), `
      const original = globalThis.fetch;
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      let engineTimeout;
      AbortSignal.timeout = duration => {
        if (duration >= 22_000) engineTimeout = duration;
        return timeout(duration);
      };
      let retryCount=0;
      const png=Uint8Array.from([137,80,78,71,13,10,26,10,0]);
      globalThis.fetch=(input,init)=>{
        const url=new URL(input);
        if(url.origin===${JSON.stringify("http://127.0.0.1:"+gateway)}) {
          const request=JSON.parse(init.body);
          const productCatalog=request.messages[0].content.includes("Product Master reference photos");
          const movementCatalog=request.messages[0].content.includes("unlinked movement items");
          if(engineTimeout !== (productCatalog ? 40_000 : movementCatalog ? 34_000 : 22_000)) throw new Error("Unexpected model deadline");
          return original(input,init);
        }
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
    assert.equal(upstreamCalls[0].model, "openclaw");
    assert.equal(upstreamCalls[0].max_tokens, 400);
    const rank = await post({ phase: "rank", photo: input.photo, candidates: [{ id: "13", label: "Red chair", photo: input.photo }] });
    assert.equal(rank.status, 200);
    assert.deepEqual((await rank.json()).value, ["13"]);
    assert.equal(upstreamCalls[1].messages[1].content.filter(part => part.type === "image_url").length, 2);
    await stop(proc);
    proc = await start({}, {
      PATH: process.env.PATH,
      STOCK_MOVEMENT_AI_PORT: env.AI_MOVEMENT_BRIDGE_PORT,
      STOCK_MOVEMENT_AI_GATEWAY_PORT: env.AI_MOVEMENT_GATEWAY_PORT,
      STOCK_MOVEMENT_AI_DAILY_LIMIT: env.AI_MOVEMENT_DAILY_LIMIT,
      STOCK_MOVEMENT_AI_TOKEN_FILE: env.AI_MOVEMENT_BRIDGE_TOKEN_FILE,
      STOCK_MOVEMENT_AI_GATEWAY_TOKEN_FILE: env.AI_MOVEMENT_GATEWAY_TOKEN_FILE,
      STOCK_MOVEMENT_AI_QUOTA_DB: env.AI_MOVEMENT_QUOTA_DB,
    });
    assert.equal((await post(input)).status, 429);
    assert.equal(upstreamCalls.length, 2);
    await stop(proc);
    proc = await start({ AI_MOVEMENT_ENVIRONMENT: "production", AI_MOVEMENT_QUOTA_DB: join(temp, "production-quota.sqlite") });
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
    assert.equal(upstreamCalls[2].model, "openclaw/inventra-movement");
    assert.equal(upstreamCalls[2].max_tokens, 4096);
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
    const nativeTool = join(temp, "fake-sheet-tool");
    const catalog = join(temp, "catalog.json");
    const upload = {phase:"clues",photo:"data:image/jpeg;base64,"+Buffer.from([255,216,255,224,255,217]).toString("base64")};
    const refs = Array.from({length:9}, (_, i) => ({
      orderId:"ORDER-" + (i+1), itemId:String(i+1), imageUrl:"https://drive.google.com/file/d/Synthetic" + (i+1) + "/view",
    }));
    await writeFile(nativeTool, "", {mode:0o700});
    await writeFile(catalog, JSON.stringify({ version:1, references:refs,
      sheets:refs.slice(0,8).map((item,i)=>({firstId:i+1,urls:[item.imageUrl],photo:upload.photo})),
    }));
    const launch = quotaName => start({
      AI_MOVEMENT_ENVIRONMENT:"production", AI_MOVEMENT_QUOTA_DB:join(temp,quotaName),
      AI_ORDER_PHOTO_SHEET_TOOL:nativeTool, AI_ORDER_PHOTO_CATALOG_PATH:catalog,
    });
    proc = await launch("order-clues-quota.sqlite");
    assert.equal((await post(upload, "wrong", "/order-photo-search")).status,401);
    assert.equal((await post(upload)).status,400);
    const orderClues = await post(upload, bridgeKey, "/order-photo-search");
    assert.equal(orderClues.status,200);
    assert.deepEqual((await orderClues.json()).value,{code:"",terms:["chair"]});
    assert.equal(upstreamCalls[0].messages[1].content[1].image_url.url,upload.photo);
    assert.equal(upstreamCalls[0].model, "openclaw/main");
    assert.equal(upstreamCalls[0].max_tokens, 400);
    const query = {...upload, phase:"catalog"};
    assert.equal((await post(query, bridgeKey, "/order-photo-search")).status,429,
      "The entire catalog must fit the remaining quota before any of it is searched");
    assert.equal(upstreamCalls.length,1);
    await stop(proc);

    upstreamCalls.length = 0;
    proc = await launch("order-catalog-quota.sqlite");
    assert.equal((await post(query,"wrong","/order-photo-search")).status,401);
    assert.equal((await post(query)).status,400);
    assert.equal((await post({...query,arbitrary:true},bridgeKey,"/order-photo-search")).status,400);
    assert.equal((await post({...query,phase:"visual"},bridgeKey,"/order-photo-search")).status,400);
    const result = await post(query,bridgeKey,"/order-photo-search");
    assert.equal(result.status,200);
    assert.deepEqual(await result.json(),{
      value:{references:[refs[0],refs[7]],unavailablePhotos:1},phase:"catalog",challenge,source:"stock-movement-bridge",
    });
    assert.deepEqual(upstreamCalls.map(call=>call.messages[1].content.filter(part=>part.type==="image_url").length).sort(),[2,8]);
    assert.ok(upstreamCalls.every(call => call.model === "openclaw/main" && call.max_tokens === 400));
    const orderQuota = new DatabaseSync(join(temp,"order-catalog-quota.sqlite"),{readOnly:true});
    try { assert.equal(orderQuota.prepare("SELECT calls FROM movement_ai_quota").get().calls,2); }
    finally { orderQuota.close(); }
    await stop(proc);

    const products = refs.map((item, index) => ({ productId: String(index + 31), imageUrl: item.imageUrl }));
    const exclusionKey = "a".repeat(64);
    await writeFile(join(temp, "movement-product-photos.json"), JSON.stringify({ version: 1, kind: "products", exclusionKey, references: products,
      sheets: products.slice(0, 8).map((item, i) => ({ firstId: i + 1, urls: [item.imageUrl], photo: upload.photo })),
    }));
    upstreamCalls.length = 0;
    proc = await launch("products-catalog-quota.sqlite");
    const productQuery = { phase: "product-catalog", photo: "https://drive.google.com/thumbnail?id=SyntheticInput&sz=w800", exclusionKey };
    assert.equal((await post(productQuery, "wrong")).status, 401);
    assert.equal((await post({ ...productQuery, photo: upload.photo })).status, 400);
    assert.equal((await post(productQuery, bridgeKey, "/order-photo-search")).status, 400);
    const stale = await post({ ...productQuery, exclusionKey: "b".repeat(64) });
    assert.equal(stale.status, 503);
    assert.equal((await stale.json()).error, "product_catalog_stale");
    assert.equal(upstreamCalls.length, 0);
    const matched = await post(productQuery);
    assert.equal(matched.status, 200);
    assert.deepEqual(await matched.json(), {
      value: { references: [products[1], products[3], products[7], products[0]], unavailablePhotos: 1, calls: 2 },
      usage: { inputTokens: 300, outputTokens: 40 }, phase: "product-catalog", challenge, source: "stock-movement-bridge",
    });
    assert.ok(upstreamCalls.every(call => call.messages[0].content.includes("Product Master reference photos")));
    assert.ok(upstreamCalls.every(call => call.model === "openclaw/inventra-movement" && call.max_tokens === 4096));
    assert.deepEqual(upstreamCalls.map(call => call.messages[1].content.filter(part => part.type === "image_url").length).sort(), [2, 8]);
    assert.equal((await post(productQuery)).status, 429, "A request cannot search part of the Product Master after the quota is used");
    await stop(proc);

    // Another variant shares tile 2. Keep that tile eligible for its unseen product.
    const sharedPhoto = { productId: "60", imageUrl: products[1].imageUrl };
    await writeFile(join(temp, "movement-product-photos.json"), JSON.stringify({ version: 1, kind: "products", exclusionKey,
      references: [...products, sharedPhoto], sheets: [{ firstId: 1, urls: products.slice(0, 8).map(item => item.imageUrl), photo: upload.photo }],
    }));
    upstreamCalls.length = 0;
    proc = await launch("products-check-more-quota.sqlite");
    const moreQuery = { ...productQuery, seenProductIds: [products[0].productId, products[1].productId, products[3].productId] };
    assert.equal((await post({ ...moreQuery, seenProductIds: ["31", "31"] })).status, 400);
    assert.equal((await post({ ...moreQuery, seenProductIds: ["9223372036854775808"] })).status, 400);
    const more = await post(moreQuery);
    assert.equal(more.status, 200);
    assert.deepEqual((await more.json()).value, { references: [sharedPhoto, products[7]], unavailablePhotos: 1, calls: 1 });
    assert.match(upstreamCalls[0].messages[0].content, /Skip these previously reviewed tile IDs and examine the remaining tiles: 1, 4\./);
    const exhausted = await post({ ...productQuery, seenProductIds: [...products, sharedPhoto].map(row => row.productId) });
    assert.equal(exhausted.status, 200);
    assert.deepEqual((await exhausted.json()).value, { references: [], unavailablePhotos: 1, calls: 0 });
    assert.equal(upstreamCalls.length, 1, "No model call when the indexed products have all been shown");
    await stop(proc);

    await writeFile(nativeTool, `#!${process.execPath}
const fs = require("fs");
const tiles = JSON.parse(fs.readFileSync(0, "utf8"));
if (tiles.length > 42) process.exit(1);
fs.writeFileSync(process.argv[2], Buffer.from([255,216,255,224,255,217]));
console.log(JSON.stringify(tiles.map(tile => tile.id)));
`, {mode:0o700});
    upstreamCalls.length = 0;
    proc = await launch("reverse-movement-quota.sqlite");
    const movementPhotos = Array.from({ length: 100 }, (_, index) =>
      `https://drive.google.com/thumbnail?id=${String(index + 1).padStart(3, "0")}${"x".repeat(197)}&sz=w240&resourcekey=${"y".repeat(200)}`);
    movementPhotos[2] = "https://drive.google.com/thumbnail?id=Unavailable&sz=w240";
    const movementQuery = {
      phase: "movement-catalog",
      references: ["https://drive.google.com/thumbnail?id=Main&sz=w800", "https://drive.google.com/thumbnail?id=Side&sz=w400"],
      candidates: movementPhotos,
    };
    assert.equal((await post(movementQuery, "wrong")).status, 401);
    assert.equal((await post(movementQuery, bridgeKey, "/order-photo-search")).status, 400);
    assert.equal((await post({ ...movementQuery, candidates: ["https://example.test/photo"] })).status, 400);
    assert.equal((await post({ ...movementQuery, candidates: [...movementPhotos, movementQuery.candidates[2]] })).status, 400);
    assert.ok(Buffer.byteLength(JSON.stringify(movementQuery)) > 24_576);
    assert.equal(upstreamCalls.length, 0);
    const movementResult = await post(movementQuery);
    assert.equal(movementResult.status, 200);
    assert.deepEqual((await movementResult.json()).value, {
      matches: [{id: "100", score: 99}, {id: "2", score: 98}, {id: "1", score: 70}], unavailablePhotos: 1, referenceCount: 2,
    });
    assert.equal(upstreamCalls.length, 1);
    assert.equal(upstreamCalls[0].model, "openclaw/inventra-movement");
    assert.equal(upstreamCalls[0].messages[1].content.filter(part => part.type === "image_url").length, 5);
  } finally {
    if (proc) await stop(proc);
    await new Promise(resolve => upstream.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});

test("the Product Master catalog indexes photos beyond the first 30 products", async t => {
  const temp = await mkdtemp(join(tmpdir(), "stock-product-photo-catalog-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const tool = join(temp, "compose"), path = join(temp, "products.json");
  await writeFile(tool, `#!${process.execPath}
const fs = require("node:fs");
const tiles = JSON.parse(fs.readFileSync(0, "utf8"));
fs.copyFileSync(tiles[0].file, process.argv[2]);
console.log(JSON.stringify(tiles.map(tile => tile.id)));
`, { mode: 0o700 });
  const photo = id => `https://drive.google.com/file/d/Synthetic${id}/view`;
  const first = Array.from({ length: 30 }, (_, index) => ({ id: String(50 - index), productCode: 'SKU', imageUrl: '' }));
  const reads = [];
  const fetcher = async value => {
    const url = new URL(value);
    if (url.hostname === "drive.google.com") {
      assert.equal(url.searchParams.get("id"), "Synthetic20");
      return new Response(Buffer.from([255, 216, 255, 224, 255, 217]), { headers: { "Content-Type": "image/jpeg" } });
    }
    assert.equal(url.pathname, "/api/products");
    assert.equal(url.searchParams.get("paged"), "1");
    const after = url.searchParams.get("after");
    reads.push(after);
    return Response.json(after ? { products: [
      { id: "20", productCode: "SKU-YELLOW", imageUrl: photo(20) },
      { id: "19", productCode: "UAT-IGNORED", imageUrl: photo(19) },
      { id: "18", productCode: "OLD", imageUrl: photo(18), deletedAt: "2026-12-11" },
      { id: "17", productCode: "EXCLUDED", imageUrl: photo(17), excludeFromMovementAI: true },
      { id: "7", productCode: "EXCLUDED-NO-PHOTO", imageUrl: "", excludeFromMovementAI: true },
    ], nextCursor: null } : { products: first, nextCursor: '21' });
  };
  assert.deepEqual(await refreshPhotoCatalog(tool, path, fetcher, "products"), { photos: 1, sheets: 1 });
  const catalog = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(catalog.references, [{ productId: "20", imageUrl: photo(20) }]);
  assert.equal(catalog.exclusionKey, createHash("sha256").update("7,17").digest("hex"));
  assert.deepEqual(reads, [null, "21"]);
  await assert.rejects(refreshPhotoCatalog(tool, path, async () => Response.json({ products: first, nextCursor: "21" }), "products"),
    /Invalid Product Master photo reference/);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), catalog, "An interrupted refresh leaves the previous index usable");
});

test("Photo catalog reads every page, preserves active references, and reuses complete sheets", async () => {
  const temp = await mkdtemp(join(tmpdir(), "stock-photo-catalog-"));
  try {
    const tool = join(temp, "compose"), path = join(temp, "catalog.json");
    const jpeg = Buffer.from([255,216,255,224,255,217]);
    const order = (id, photo) => ({ id, productImages: [
      { id:"1", orderId:id, imageUrl:"https://drive.google.com/file/d/"+photo+"/view" },
    ] });
    const pages = [
      [...Array.from({length:99}, (_, i) => ({id:"Order-"+i, productImages:[]})), order("Order-last-first","First")],
      [order("Order-second","Second"),order("UAT-excluded","Ignore")],
    ];
    const downloads = [];
    const reads = [];
    const fetcher = async location => {
      const url = new URL(location);
      if (url.origin === "https://inventra-beta-one.vercel.app") {
        const page = Number(url.searchParams.get("page"));
        reads.push(page);
        return Response.json({ page, pageSize:100, total:102, orders:pages[page-1] });
      }
      assert.equal(url.origin,"https://drive.google.com");
      downloads.push(url.searchParams.get("id"));
      return new Response(jpeg,{headers:{"Content-Type":"image/jpeg"}});
    };
    await writeFile(tool,`#!${process.execPath}
const fs = require("node:fs");
const tiles = JSON.parse(fs.readFileSync(0, "utf8"));
fs.copyFileSync(tiles[0].file, process.argv[2]);
console.log(JSON.stringify(tiles.map(tile => tile.id)));
`,{mode:0o700});
    assert.deepEqual(await refreshOrderPhotoCatalog(tool,path,fetcher),{photos:2,sheets:1});
    const first = JSON.parse(await readFile(path,"utf8"));
    assert.deepEqual(first.references.map(row=>row.orderId),["Order-last-first","Order-second"]);
    assert.equal(first.sheets[0].firstId,1);
    assert.deepEqual(await readdir(temp),["catalog.json","compose"]);
    assert.deepEqual(await refreshOrderPhotoCatalog(tool,path,fetcher),{photos:2,sheets:1});
    assert.deepEqual(reads,[1,2,1,2]);
    assert.deepEqual(downloads.sort(),["First","Second"]);
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
});
