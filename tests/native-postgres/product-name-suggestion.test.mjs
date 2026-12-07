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
  STOCK_PREVIEW_PRODUCT_NAME_URL: "https://synthetic.trycloudflare.com/product-drafts/live",
  STOCK_PREVIEW_PRODUCT_NAME_TOKEN: "a".repeat(64),
};
const sample = { details: "Muted green glazed stoneware rice bowl, 14 cm", currentName: "", variant: "" };

function setup(overrides = {}, reply = (challenge, payload) => ({ source: "mac-openclaw", challenge, suggestion: "Green Stoneware Rice Bowl", usedPhoto: Boolean(payload.imageUrl) })) {
  const calls = [];
  const connection = load("src/modules/products/infrastructure/openclaw-name-suggestion.ts", {
    "server-only": {}, "node:crypto": { randomBytes },
    "@/shared/lib/drive-photo-preview": load("src/shared/lib/drive-photo-preview.ts", {}),
  }, {
    process: { env: { ...env, ...overrides } },
    async fetch(url, options) {
      calls.push({ url: String(url), options });
      assert.equal(options.redirect, "error");
      return Response.json(reply(options.headers["X-Stock-Poc-Challenge"], JSON.parse(options.body)));
    },
  });
  const { GET, POST } = load("src/app/api/products/name-suggestion/route.ts", {
    "@/modules/products/infrastructure/openclaw-name-suggestion": connection,
  });
  const send = (input = sample, requestOrigin = origin) => POST(new Request(`${origin}/api/products/name-suggestion`, {
    method: "POST", headers: { Origin: requestOrigin, "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
  const probe = (hostname = host) => GET(new Request(`https://${hostname}/api/products/name-suggestion`));
  return { send, probe, calls };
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
  assert.equal(calls[0].url, env.STOCK_PREVIEW_PRODUCT_NAME_URL);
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
    { STOCK_PREVIEW_PRODUCT_NAME_TOKEN: "" },
    { STOCK_PREVIEW_PRODUCT_NAME_URL: "https://synthetic.trycloudflare.com/other" },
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
