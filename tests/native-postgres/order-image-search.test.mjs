import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { movementAIPhotoPart, movementAIPhotoSource, orderSearchUploadSource } from "../../tools/movement-ai-photos.mjs";

function load(file, imports = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync("src/" + file, "utf8"), {
    compilerOptions: {module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText, {exports, URL, Buffer, Response, AbortSignal, require(name) {
    assert.ok(Object.hasOwn(imports,name),name);
    return imports[name];
  }});
  return exports;
}

const jpeg = Buffer.from([255,216,255,224,255,217]);
const dataUrl = "data:image/jpeg;base64,"+jpeg.toString("base64");
const origin = "https://inventra.example.com";
const plain = value => JSON.parse(JSON.stringify(value));
const contracts = load("modules/orders/order-image-search-contract.ts");
const movementContracts = load("modules/inventory/movement-ai-contracts.ts");
const application = load("modules/inventory/application/suggest-movement-product.ts",{"../movement-ai-contracts":movementContracts});
const item = {
  orderId:"ORDER-OLD",orderStatus:"complete",orderDate:"2026-01-01",itemId:"old-item",
  itemCode:"CHAIR-R",productName:"Red chair",variant:"",imageUrl:"https://drive.google.com/file/d/Sample/view",
};
class PersistenceFailure extends Error { status = 401; }
class EngineError extends Error {}

function setup({exact=false, enabled=true, visual=[], noText=false, modelFails=false, visualFails=false}={}) {
  const calls = [];
  let inTransaction = false;
  const db = {PersistenceFailure, async transaction(write,operation) {
    assert.equal(write,false);
    inTransaction = true;
    try { return await operation(); } finally { inTransaction = false; }
  }};
  const matcher = {
    ...application,orderImageSearchConnection:()=>enabled ? {origin,environment:"production"} : undefined,
    MovementAICapacityExceeded:EngineError,MovementAIServiceError:EngineError,
    movementPhotoForAI:()=> "https://drive.google.com/thumbnail?id=Sample&sz=w400",
    async readOrderVisualCandidates(connection, photo) {
      assert.equal(connection.environment,"production");
      assert.equal(photo,dataUrl);
      assert.equal(inTransaction,false);
      if (visualFails) throw new Error("Index unavailable");
      return visual.map(({orderId,itemId,imageUrl}) => ({orderId,itemId,imageUrl}));
    },
    async readMovementAIClues(connection, photo) {
      assert.equal(connection.environment,"production");
      assert.equal(photo,dataUrl);
      assert.equal(inTransaction,false);
      calls.push("clues");
      if (modelFails) throw new Error("Model unavailable");
      return {value:{code:exact?"CHAIR-R":"",terms:["red chair"]},usage:null};
    },
    async rankMovementAICandidates(connection,photo,candidates) {
      assert.equal(connection.environment,"production");
      assert.equal(photo,dataUrl);
      assert.equal(inTransaction,false);
      assert.deepEqual(plain(candidates.map(c=>c.id)),["1","2","3"]);
      calls.push("rank");
      return {value:["9","2","1","3"],usage:null};
    },
  };
  const server = load("modules/orders/order-image-search-server.ts",{
    "server-only":{},"@/infrastructure/persistence/postgres/database":db,"@/modules/inventory/movement-ai-server":matcher,
    "./infrastructure/postgres/order-image-candidates":{async readOrderImageCandidates(code,terms,preview) {
      assert.equal(inTransaction,true);
      assert.equal(code,exact?"CHAIR-R":"");
      assert.deepEqual(plain(terms),["red chair"]);
      assert.equal(preview,false);
      calls.push("catalogue");
      if (noText) return [];
      return exact ? [{...item,exact}] : [
        {...item,exact},{...item,itemId:"second-item",exact},{...item,orderId:"ORDER-2",exact},
      ];
    }, async readIndexedOrderImageCandidates(references) {
      assert.equal(inTransaction,true);
      // The database rechecks active items and the current image before returning a match.
      assert.deepEqual(plain(references), visual.map(({orderId,itemId,imageUrl})=>({orderId,itemId,imageUrl})));
      return visual.filter(row=>row.orderId!=="ORDER-REMOVED");
    }},
  });
  const route = load("app/api/orders/photo-search/route.ts",{
    "@/composition/postgres/route":{authorizeStaging(){}},
    "@/infrastructure/persistence/postgres/database":db,"@/modules/inventory/movement-ai-server":matcher,
    "@/modules/orders/order-image-search-contract":contracts,"@/modules/orders/order-image-search-server":server,
  });
  return {calls, send:(body=jpeg,requestOrigin=origin,mediaType="image/jpeg")=>route.POST(new Request(origin+"/api/orders/photo-search",{
    method:"POST",body,headers:{Origin:requestOrigin,"Content-Type":mediaType},
  }))};
}

test("Orders photo search compares saved item photos and returns one ranked match per order",async()=>{
  const api=setup();
  const response=await api.send();
  assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"no-store");
  assert.deepEqual((await response.json()).orders.map(match=>[match.orderId,match.itemId]),[
    ["ORDER-OLD","second-item"],["ORDER-2","old-item"],
  ]);
  assert.deepEqual(api.calls,["clues","catalogue","rank"]);
});

test("one exact product code skips comparison; invalid uploads and unrelated origins skip the model",async()=>{
  const api=setup({exact:true});
  assert.equal((await api.send(jpeg,"https://other.example.com")).status,403);
  assert.equal((await api.send(jpeg,origin,"image/png")).status,415);
  assert.equal((await api.send(Buffer.alloc(contracts.maxOrderSearchImageBytes + 1))).status,413);
  assert.equal((await api.send(Buffer.from("fake image"))).status,422);
  assert.equal((await setup({enabled:false}).send()).status,404);
  assert.deepEqual(api.calls,[]);
  assert.equal((await api.send()).status,200);
  assert.deepEqual(api.calls,["clues","catalogue"]);
});

test("the Mac order route can read a bounded JPEG upload while the Movement input remains URL-only",async()=>{
  assert.throws(()=>orderSearchUploadSource("https://drive.google.com/thumbnail?id=Sample&sz=w800"));
  assert.throws(()=>orderSearchUploadSource(dataUrl+"junk"));
  assert.throws(()=>movementAIPhotoSource(dataUrl,800,"production"));
  const source=orderSearchUploadSource(dataUrl);
  const result=await movementAIPhotoPart(source,new AbortController().signal,()=>assert.fail("Upload must not be fetched"));
  assert.equal(result.image_url.url,dataUrl);
});

test("Orders returns likely photo matches when the text search misses or the model is unavailable",async()=>{
  const likely = {...item,orderId:"ORDER-VISUAL",productName:""};
  const removed = {...item,orderId:"ORDER-REMOVED"};
  for (const modelFails of [false,true]) {
    const api = setup({noText:true,modelFails,visual:[removed,likely]});
    const response = await api.send();
    assert.equal(response.status,200);
    assert.deepEqual((await response.json()).orders,[{...likely,matchKind:"likely"}]);
  }
});

test("Orders keeps the model match when it and the image index find the same order",async()=>{
  const likely = {...item,orderId:"ORDER-VISUAL"};
  const api = setup({exact:true,visual:[{...item,itemId:"different-item"},likely]});
  assert.deepEqual((await (await api.send()).json()).orders,[item,{...likely,matchKind:"likely"}]);
  const fallback = setup({exact:true,visualFails:true});
  assert.deepEqual((await (await fallback.send()).json()).orders,[item]);
});
