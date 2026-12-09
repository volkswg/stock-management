import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(file, imports, globals) {
  const exports = {};
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(outputText, {
    exports, URL, Buffer, Response, AbortSignal, ...globals,
    require(name) { assert.ok(Object.hasOwn(imports, name), name); return imports[name]; },
  });
  return exports;
}

const host = "stock-management-synthetic-volkswgs-projects.vercel.app";
const origin = `https://${host}`;
const env = {
  VERCEL_ENV: "preview", VERCEL_URL: host,
  AI_PRODUCT_NAME_PREVIEW_URL: "https://synthetic.trycloudflare.com/product-drafts/live",
  AI_PRODUCT_NAME_PREVIEW_TOKEN: "a".repeat(64),
};
const sample = { details: "Muted green glazed stoneware rice bowl, 14 cm", currentName: "", variant: "" };

const productionOrigin = "https://stock.example.com";
const production = {
  VERCEL_ENV: "production",
  AI_PRODUCT_NAME_ENABLED: "true",
  AI_PRODUCT_NAME_ORIGIN: productionOrigin,
  AI_PRODUCT_NAME_URL: "https://names.example.com/product-drafts/live",
  AI_PRODUCT_NAME_TOKEN: "b".repeat(64),
};
const photo = "https://drive.google.com/file/d/saved-photo_123/view";
class OrderCatalogueError extends Error {
  constructor(status) { super("Order item error"); this.status = status; }
}
function setup(overrides = {}, reply = (challenge, payload) => ({
  source: overrides.VERCEL_ENV === "production" ? "stock-name-bridge" : "mac-openclaw", challenge,
  suggestion: overrides.VERCEL_ENV === "production" ? "ชามข้าวสีเขียว" : "Green Stoneware Rice Bowl",
  usedPhoto: Boolean(payload.imageUrl),
}), getItem = async () => ({ imageUrl: photo })) {
  const calls = [];
  const reads = [];
  const bridge = load("src/infrastructure/external/openclaw/bridge-client.ts", {
    "server-only": {}, "node:crypto": { randomBytes },
  }, {
    async fetch(url, options) {
      calls.push({ url: String(url), options });
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      const header = overrides.VERCEL_ENV === "production" ? "X-Stock-Name-Challenge" : "X-Stock-Poc-Challenge";
      const challenge = options.headers[header];
      assert.match(challenge, /^[a-f0-9]{32}$/);
      const result = reply(challenge, JSON.parse(options.body));
      return result instanceof Response ? result : Response.json(result);
    },
  });
  const connection = load("src/modules/products/infrastructure/openclaw-name-suggestion.ts", {
    "server-only": {},
    "@/infrastructure/external/openclaw/bridge-client": bridge,
    "@/config/ai-features": load("src/config/ai-features.ts", {}),
    "@/shared/lib/drive-photo-preview": load("src/shared/lib/drive-photo-preview.ts", {}),
  }, {
    process: { env: { ...env, ...overrides } },
  });
  const { GET, POST } = load("src/app/api/products/name-suggestion/route.ts", {
    "@/modules/products/infrastructure/openclaw-name-suggestion": connection,
    "@/modules/orders/product-catalogue-server": { OrderCatalogueError },
    "@/composition/order-products": { orderProducts: () => ({ async read(...ids) {
      reads.push(ids);
      return getItem(...ids);
    } }) },
    "@/infrastructure/persistence/postgres/database": { async transaction(mutation, fn) {
      assert.equal(mutation, false);
      return fn();
    } },
  });
  const appOrigin = overrides.VERCEL_ENV === "production" ? productionOrigin : origin;
  const send = (input = sample, requestOrigin = appOrigin) => POST(new Request(`${appOrigin}/api/products/name-suggestion`, {
    method: "POST", headers: { Origin: requestOrigin, "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
  const probe = (hostname = new URL(appOrigin).hostname) => GET(new Request(`https://${hostname}/api/products/name-suggestion`));
  return { send, probe, calls, reads };
}

test("the protected Preview can discover the feature without contacting OpenClaw", async () => {
  const exposed = setup();
  assert.deepEqual(await exposed.probe().json(), { enabled: true });
  assert.deepEqual(await exposed.probe("another.vercel.app").json(), { enabled: false });
  assert.deepEqual(await setup({ VERCEL_ENV: "production" }).probe().json(), { enabled: false });
  assert.equal(exposed.calls.length, 0);
});

test("Preview generates a draft using only supplied naming context", async () => {
  const { send, calls } = setup();
  const response = await send({ ...sample, variant: "14 cm", productCode: "SKU-PRIVATE" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { suggestion: "Green Stoneware Rice Bowl" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, env.AI_PRODUCT_NAME_PREVIEW_URL);
  assert.deepEqual(JSON.parse(calls[0].options.body), { details: `Details: ${sample.details}\nVariant: 14 cm` });
});

test("the saved Drive viewer URL becomes an image URL and works without text", async () => {
  const p = setup();
  const response = await p.send({ details: "", currentName: "", variant: "",
    imageUrl: "https://drive.google.com/file/d/saved-photo_123/view?resourcekey=0-res" });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(p.calls[0].options.body), {
    details: "", imageUrl: "https://drive.google.com/thumbnail?id=saved-photo_123&sz=w800&resourcekey=0-res",
  });
});

test("only the exact Preview fixture or a recognized Drive photo may be sent to the bridge", async () => {
  const p = setup();
  for (const imageUrl of ["https://untrusted.invalid/photo.jpg", "http://127.0.0.1/photo",
    "https://synthetic.trycloudflare.com/other.png", "https://drive.google.com/url?to=https://untrusted.invalid"]) {
    assert.equal((await p.send({ ...sample, imageUrl })).status, 422);
  }
  assert.equal(p.calls.length, 0);
  const imageUrl = "https://synthetic.trycloudflare.com/fixtures/order-item-photo.png";
  assert.equal((await p.send({ ...sample, details: "", imageUrl })).status, 200);
  assert.deepEqual(JSON.parse(p.calls[0].options.body), { details: "", imageUrl });
});

test("a text-only bridge response cannot be applied to a requested photo suggestion", async () => {
  const p = setup({}, challenge => ({ source: "mac-openclaw", challenge, suggestion: "Unsupported guess", usedPhoto: false }));
  const response = await p.send({ ...sample, imageUrl: "https://drive.google.com/file/d/saved-photo_123/view" });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, "product_photo_unavailable");
});

test("unconfigured, production, invalid destination, cross-origin and empty requests do not call the model", async () => {
  for (const overrides of [
    { VERCEL_ENV: "production" },
    { AI_PRODUCT_NAME_PREVIEW_TOKEN: "" },
    { AI_PRODUCT_NAME_PREVIEW_URL: "https://synthetic.trycloudflare.com/other" },
  ]) {
    const p = setup(overrides);
    assert.equal((await p.send()).status, 404);
    assert.equal(p.calls.length, 0);
  }
  const p = setup();
  assert.equal((await p.send(sample, "https://untrusted.invalid")).status, 403);
  assert.equal((await p.send({ ...sample, details: "" })).status, 400);
  assert.equal((await p.send({ ...sample, variant: "x".repeat(4100) })).status, 413);
  assert.equal(p.calls.length, 0);
});

test("a response not tied to this request preserves manual entry", async () => {
  const p = setup({}, () => ({ source: "mac-openclaw", challenge: "different", suggestion: "Bad suggestion" }));
  const response = await p.send();
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /enter a name manually/);
});

const orderPhoto = { orderId: "ORDER-11", itemId: "32", details: "", currentName: "", variant: "", imageUrl: photo };

test("production uses the saved order photo, a separate bridge credential and a Thai suggestion", async () => {
  const p = setup(production);
  assert.deepEqual(await p.probe().json(), { enabled: true });
  assert.deepEqual(await p.probe(host).json(), { enabled: false });
  assert.equal(p.reads.length, 0);
  const response = await p.send(orderPhoto);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { suggestion: "ชามข้าวสีเขียว" });
  assert.deepEqual(p.reads, [["ORDER-11", "32"]]);
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].url, production.AI_PRODUCT_NAME_URL);
  assert.equal(p.calls[0].options.headers.Authorization, `Bearer ${production.AI_PRODUCT_NAME_TOKEN}`);
  assert.deepEqual(JSON.parse(p.calls[0].options.body), {
    details: "", imageUrl: "https://drive.google.com/thumbnail?id=saved-photo_123&sz=w800",
  });
});

test("production rejects unbound and changed photos before any provider call", async () => {
  const p = setup(production);
  assert.equal((await p.send({ ...orderPhoto, itemId: " " })).status, 400);
  assert.equal((await p.send(orderPhoto, origin)).status, 403);
  assert.equal(p.reads.length, 0);
  assert.equal((await p.send({ ...orderPhoto, imageUrl: "https://drive.google.com/file/d/other-photo/view" })).status, 409);
  assert.equal(p.calls.length, 0);
  const missing = setup(production, undefined, async () => { throw new OrderCatalogueError(404); });
  assert.equal((await missing.send(orderPhoto)).status, 404);
  assert.equal(missing.calls.length, 0);
  const empty = setup(production, undefined, async () => ({ imageUrl: "" }));
  assert.equal((await empty.send({ ...orderPhoto, imageUrl: "" })).status, 422);
  assert.equal(empty.calls.length, 0);
});

test("production stays off unless explicitly enabled with a stable connector", async () => {
  for (const overrides of [{ AI_PRODUCT_NAME_ENABLED: "false" },
    { AI_PRODUCT_NAME_TOKEN: "" }, { AI_PRODUCT_NAME_URL: env.AI_PRODUCT_NAME_PREVIEW_URL },
    { AI_PRODUCT_NAME_URL: "https://127.0.0.1/product-drafts/live" }]) {
    const p = setup({ ...production, ...overrides });
    assert.deepEqual(await p.probe().json(), { enabled: false });
    assert.equal((await p.send(orderPhoto)).status, 404);
    assert.equal(p.reads.length, 0);
    assert.equal(p.calls.length, 0);
  }
});

test("production keeps manual entry available on quota exhaustion or a non-Thai response", async () => {
  const busy = setup(production, () => new Response(null, { status: 429 }));
  const response = await busy.send(orderPhoto);
  assert.equal(response.status, 429);
  assert.equal((await response.json()).code, "product_name_busy");
  const fallback = setup(production, challenge => ({ source: "stock-name-bridge", challenge, suggestion: "Green bowls", usedPhoto: true }));
  assert.equal((await fallback.send(orderPhoto)).status, 502);
});

test("a temporary production Quick Tunnel requires opt-in and a separate guarded bridge", async () => {
  const temporary = { ...production, AI_PRODUCT_NAME_URL: env.AI_PRODUCT_NAME_PREVIEW_URL,
    AI_PRODUCT_NAME_ALLOW_QUICK_TUNNEL: "true" };
  const enabled = setup(temporary);
  assert.equal((await enabled.send(orderPhoto)).status, 200);
  const reused = setup({ ...temporary, AI_PRODUCT_NAME_TOKEN: env.AI_PRODUCT_NAME_PREVIEW_TOKEN });
  assert.equal((await reused.send(orderPhoto)).status, 404);
  const wrongBridge = setup(temporary, challenge => ({ source: "mac-openclaw", challenge,
    suggestion: "ชามข้าวสีเขียว", usedPhoto: true }));
  assert.equal((await wrongBridge.send(orderPhoto)).status, 502);
});
test("old product naming settings still work and retained preview tokens cannot reach production", async () => {
  const oldProduction = {
    VERCEL_ENV: "production",
    STOCK_PRODUCT_NAME_ENABLED: "true",
    STOCK_PRODUCT_NAME_ORIGIN: productionOrigin,
    STOCK_PRODUCT_NAME_URL: production.AI_PRODUCT_NAME_URL,
    STOCK_PRODUCT_NAME_TOKEN: production.AI_PRODUCT_NAME_TOKEN,
  };
  const legacy = setup(oldProduction);
  assert.equal((await legacy.probe().json()).enabled, true);
  const disabled = setup({ ...oldProduction, AI_PRODUCT_NAME_ENABLED: "false" });
  assert.equal((await disabled.probe().json()).enabled, false);
  const overlapping = setup({ ...production, STOCK_PREVIEW_PRODUCT_NAME_TOKEN: production.AI_PRODUCT_NAME_TOKEN });
  assert.equal((await overlapping.probe().json()).enabled, false);
});

test("the JSON switch controls product naming in production and preview", async () => {
  const enabled = setup({ ...production, AI_PRODUCT_NAME_ENABLED: "false", AI_FEATURE: '{"product_name":true}' });
  assert.equal((await enabled.probe().json()).enabled, true);
  const disabled = setup({ ...production, AI_FEATURE: '{"movement":true}' });
  assert.equal((await disabled.probe().json()).enabled, false);
  const previewOff = setup({ AI_FEATURE: '{"product_name":false}' });
  assert.equal((await previewOff.probe().json()).enabled, false);
  assert.equal(previewOff.calls.length, 0);
});
