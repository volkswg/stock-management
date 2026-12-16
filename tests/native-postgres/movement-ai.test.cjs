/* eslint-disable @typescript-eslint/no-require-imports -- Existing TypeScript runtime harness exercises the actual use case. */
require('../helpers/postgres-runtime.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { suggestMovementProduct } = require('../../src/modules/inventory/application/suggest-movement-product.ts');
const chair = (id, exact = false) => ({ id, exact, photo: 'photo-' + id, imageUrl: '/sample', productCode: id, productName: 'chair', variant: id });
const usage = { inputTokens: 100, outputTokens: 10 };
test('exact catalogue code skips photo comparison', async () => {
  const result = await suggestMovementProduct({
    photo: 'saved', extract: async photo => { assert.equal(photo, 'saved'); return { value: { code: '1', terms: ['chair'] }, usage }; },
    find: async clues => { assert.equal(clues.code, '1'); return [chair('1', true), chair('2')]; },
    compare: async () => assert.fail('Exact SKU should not make a second call'),
  });
  assert.deepEqual(result.suggestions.map(row => row.id), ['1']);
  assert.deepEqual(result.usage, { calls: 1, ...usage });
  assert.equal(result.suggestions[0].photo, undefined);
});
test('vision ranks only known pictured candidates and usage adds both calls', async () => {
  const result = await suggestMovementProduct({
    photo: 'saved', extract: async () => ({ value: { code: '', terms: [] }, usage }),
    find: async () => Array.from({ length: 7 }, (_, i) => chair(String(i + 1))),
    compare: async (_, shortlist) => {
      assert.equal(shortlist.length, 5);
      return { value: ['2','2','999','1','3','5'], usage };
    },
  });
  assert.deepEqual(result.suggestions.map(row => row.id), ['2','1','3']);
  assert.deepEqual(result.usage, { calls: 2, inputTokens: 200, outputTokens: 20 });
});
test('no clear match never auto-selects a candidate and does not invent usage', async () => {
  const result = await suggestMovementProduct({
    photo: 'saved', extract: async () => ({ value: { code: '', terms: ['unlisted'] }, usage: null }),
    find: async () => [chair('1'), chair('2')],
    compare: async () => ({ value: [], usage }),
  });
  assert.deepEqual(result, { suggestions: [], usage: { calls: 2, inputTokens: null, outputTokens: null } });
});

test('three matching saved references fill the shortlist without using OpenClaw', async () => {
  const samePhoto = ['13', '19', '27'].map(id => ({ id, productCode: id, productName: 'Chair', variant: id, imageUrl: '/sample' }));
  const noModel = async () => assert.fail('A saved-media match needs no model call');
  const result = await suggestMovementProduct({
    photo: 'shared-media', findSamePhoto: async () => samePhoto,
    searchPhotos: noModel, extract: noModel, find: noModel, compare: noModel,
  });
  assert.deepEqual(result, { suggestions: samePhoto, usage: { calls: 0, inputTokens: 0, outputTokens: 0 } });
});

test('saved reference matches lead a shortlist that is filled in visual confidence order', async () => {
  const samePhoto = chair('13');
  const noTextSearch = async () => assert.fail('A visual match needs no text shortlist');
  const result = await suggestMovementProduct({ photo: 'shared-media', findSamePhoto: async () => [samePhoto],
    searchPhotos: async (photo, hasSavedMatch) => {
      assert.equal(photo, 'shared-media');
      assert.equal(hasSavedMatch, true);
      return { suggestions: [chair('19'), chair('13'), chair('21')], usage: { calls: 2, ...usage } };
    }, extract: noTextSearch, find: noTextSearch, compare: noTextSearch });
  assert.deepEqual(result.suggestions.map(row => row.id), ['13', '19', '21']);
  assert.deepEqual(result.usage, { calls: 2, ...usage });
});

test('an unavailable visual search preserves a saved match and reports the incomplete shortlist', async () => {
  const result = await suggestMovementProduct({ photo: 'shared-media', findSamePhoto: async () => [chair('13')],
    searchPhotos: async () => undefined, extract: async () => assert.fail('No search after a saved match'),
    find: async () => [], compare: async () => ({ value: [], usage: null }) });
  assert.deepEqual(result.suggestions.map(row => row.id), ['13']);
  assert.equal(result.additionalMatchesUnavailable, true);
});

test('a visual catalog match never depends on matching the product name or a readable SKU', async () => {
  const suggestion = { id: '43', productCode: 'Y-01', productName: 'เสื้อลายขวางสีเหลือง', variant: 'เหลือง', imageUrl: '/sample' };
  const noTextSearch = async () => assert.fail('A visual match must not depend on a text shortlist');
  const found = { suggestions: [suggestion], usage: { calls: 2, ...usage }, unavailablePhotos: 1 };
  const result = await suggestMovementProduct({ photo: 'same-design', findSamePhoto: async () => [],
    searchPhotos: async () => found, extract: noTextSearch, find: noTextSearch, compare: noTextSearch });
  assert.deepEqual(result, found);
});

test('a visible SKU can still match after a visual miss, with all model calls counted', async () => {
  const result = await suggestMovementProduct({ photo: 'saved', searchPhotos: async () => ({
    suggestions: [], usage: { calls: 2, ...usage }, unavailablePhotos: 5,
  }), extract: async () => ({ value: { code: '1', terms: [] }, usage }),
  find: async () => [chair('1', true)], compare: async () => assert.fail('The exact SKU needs no rank request') });
  assert.deepEqual(result.suggestions.map(row => row.id), ['1']);
  assert.deepEqual(result.usage, { calls: 3, inputTokens: 200, outputTokens: 20 });
  assert.equal(result.unavailablePhotos, 5);
});

const { movementAIConnection, movementPhotoForAI, orderImageSearchConnection } = require('../../src/modules/inventory/infrastructure/movement-ai-bridge.ts');
const { movementAIIdsAllowed } = require('../../src/modules/inventory/movement-ai-contracts.ts');

test('movement and order catalog requests retain their paths, authentication and response challenge', async t => {
  const { readMovementAIClues, searchOrderPhotoCatalog } = require('../../src/modules/inventory/infrastructure/movement-ai-bridge.ts');
  const origin = 'https://inventra.example.com';
  const token = 'a'.repeat(64);
  const host = 'https://bridge.example.com';
  const connection = { origin, token, environment: 'production', endpoint: new URL('/movement-suggestions', host) };
  const catalogConnection = { ...connection, endpoint: new URL('/order-photo-search', host) };
  const photo = 'synthetic-photo';
  const controller = new AbortController();
  const calls = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    const { phase, photo: sentPhoto } = JSON.parse(options.body);
    calls.push(url.href);
    assert.equal(sentPhoto, photo);
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.headers['Content-Type'], 'application/json');
    const challenge = options.headers['X-Stock-Movement-AI-Challenge'];
    assert.match(challenge, /^[a-f0-9]{32}$/);
    const value = phase === 'clues' ? { code: 'SKU', terms: ['Chair'] } : {
      references: [{ orderId: 'ORDER-1', itemId: 'ITEM-1', imageUrl: 'https://drive.google.com/file/d/Fixture/view' }],
      unavailablePhotos: 0,
    };
    return Response.json({ source: 'stock-movement-bridge', challenge: calls.length === 3 ? 'incorrect' : challenge, phase, value });
  });
  assert.deepEqual((await readMovementAIClues(connection, photo, controller.signal)).value, { code: 'SKU', terms: ['chair'] });
  assert.equal((await searchOrderPhotoCatalog(catalogConnection, photo, controller.signal)).references[0].orderId, 'ORDER-1');
  await assert.rejects(searchOrderPhotoCatalog(catalogConnection, photo, controller.signal), { code: 'bridge_response_invalid' });
  assert.deepEqual(calls, [`${host}/movement-suggestions`, `${host}/order-photo-search`, `${host}/order-photo-search`]);
});

test('the Product Master bridge has a longer deadline, preserves usage and rejects invalid product IDs', async t => {
  const { searchMovementProductPhotos } = require('../../src/modules/inventory/infrastructure/movement-ai-bridge.ts');
  const connection = { origin: 'https://inventra.example.com', token: 'a'.repeat(64), environment: 'production',
    endpoint: new URL('https://bridge.example.com/movement-suggestions') };
  let productId = '9223372036854775807';
  let routerTimeout = false;
  let seenProductIds = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', duration => {
    deadlines.push(duration);
    return timeout(duration);
  });
  const imageUrl = 'https://drive.google.com/file/d/Match/view';
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, connection.endpoint);
    assert.deepEqual(JSON.parse(options.body), { phase: 'product-catalog', photo: 'synthetic', exclusionKey: 'a'.repeat(64),
      ...(seenProductIds.length ? { seenProductIds } : {}) });
    if (routerTimeout) return Response.json({ error: 'unavailable' }, { status: 504 });
    return Response.json({ phase: 'product-catalog', source: 'stock-movement-bridge', usage,
      challenge: options.headers['X-Stock-Movement-AI-Challenge'],
      value: { references: [{ productId, imageUrl }], calls: 2, unavailablePhotos: 1 } });
  });
  const search = () => searchMovementProductPhotos(connection, 'synthetic', 'a'.repeat(64), new AbortController().signal, seenProductIds);
  assert.deepEqual(await search(), { references: [{ productId, imageUrl }], unavailablePhotos: 1, usage: { calls: 2, ...usage } });
  seenProductIds = ['17', '23', '42'];
  assert.deepEqual((await search()).references, [{ productId, imageUrl }]);
  productId = '9223372036854775808';
  await assert.rejects(search(), { code: 'bridge_unavailable' });
  routerTimeout = true;
  await assert.rejects(search(), { status: 504, code: 'bridge_timeout', errorSource: 'ai_bridge' });
  assert.deepEqual(deadlines, [55_000, 55_000, 55_000, 55_000]);
});

test('Product Master movement suggestions accept only distinct results from the submitted page', async t => {
  const { searchUnlinkedMovementPhotos } = require('../../src/modules/inventory/infrastructure/movement-ai-bridge.ts');
  const connection = { endpoint: new URL('https://bridge.example.com/movement-suggestions'),
    environment: 'production', origin: 'https://inventra.example.com', token: 'd'.repeat(64) };
  const references = ['main-angle', 'confirmed-side-angle'];
  const candidates = ['first-photo', 'second-photo'];
  let matches = [{ id: '1', score: 61 }, { id: '2', score: 94 }];
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, connection.endpoint);
    assert.deepEqual(JSON.parse(options.body), { phase: 'movement-catalog', references, candidates });
    return Response.json({ phase: 'movement-catalog', source: 'stock-movement-bridge',
      challenge: options.headers['X-Stock-Movement-AI-Challenge'],
      value: { matches, unavailablePhotos: 0, referenceCount: 2 } });
  });
  const search = () => searchUnlinkedMovementPhotos(connection, references, candidates, new AbortController().signal);
  assert.deepEqual(await search(), {
    matches: [{ position: 1, score: 94 }, { position: 0, score: 61 }],
    unavailablePhotos: 0, referenceCount: 2,
  });
  matches = [{ id: '3', score: 99 }];
  await assert.rejects(search(), { code: 'engine_response_invalid' });
  matches = [{ id: '1', score: 90 }, { id: '1', score: 91 }];
  await assert.rejects(search(), { code: 'engine_response_invalid' });
});

test('production bridge is opt-in, origin-bound, separate from preview and product naming, and rejects fixture photos',()=>{
 const saved={...process.env};
 const env={
  VERCEL_ENV:'production',AI_MOVEMENT_ENABLED:'true',AI_MOVEMENT_ORIGIN:'https://inventra.example.com',
  AI_MOVEMENT_URL:'https://synthetic-prod-connector.trycloudflare.com/movement-suggestions',
  AI_MOVEMENT_TOKEN:'a'.repeat(64),AI_MOVEMENT_ALLOW_QUICK_TUNNEL:'true',
  AI_MOVEMENT_PREVIEW_TOKEN:'b'.repeat(64),AI_PRODUCT_NAME_TOKEN:'c'.repeat(64),
 };
 try {
  for(const k of ['STOCK_UAT_HOSTED_BROWSER','AI_MOVEMENT_PREVIEW_URL','STOCK_PREVIEW_MOVEMENT_AI_URL'])delete process.env[k];
  Object.assign(process.env,env);
  assert.equal(movementAIConnection().environment,'production');
  for(const [key,value] of [
   ['AI_MOVEMENT_ENABLED','false'],
   ['AI_MOVEMENT_TOKEN',env.AI_MOVEMENT_PREVIEW_TOKEN],
   ['AI_MOVEMENT_TOKEN',env.AI_PRODUCT_NAME_TOKEN],
   ['STOCK_PREVIEW_MOVEMENT_AI_TOKEN',env.AI_MOVEMENT_TOKEN],
   ['STOCK_PRODUCT_NAME_TOKEN',env.AI_MOVEMENT_TOKEN],
   ['AI_MOVEMENT_PREVIEW_URL',env.AI_MOVEMENT_URL],
   ['STOCK_PREVIEW_MOVEMENT_AI_URL',env.AI_MOVEMENT_URL],
   ['AI_MOVEMENT_ALLOW_QUICK_TUNNEL','false'],
   ['AI_MOVEMENT_URL','http://synthetic.trycloudflare.com/movement-suggestions'],
   ['AI_MOVEMENT_URL','https://inventory.example.com/local'],
   ['AI_MOVEMENT_URL','https://localhost/movement-suggestions'],
   ['STOCK_UAT_HOSTED_BROWSER','reviewed-preview-movement-ai-uat-v1'],
  ]) {
   const prior=process.env[key];
   process.env[key]=value;
   assert.equal(movementAIConnection(),undefined,key);
   if(prior===undefined)delete process.env[key];else process.env[key]=prior;
  }
  assert.equal(movementPhotoForAI('/assets/movement-ai-uat/chair-red.png',800,'production'),'');
  assert.equal(movementPhotoForAI('https://external.invalid/photo',800,'production'),'');
  assert.equal(movementPhotoForAI('https://drive.google.com/file/d/SyntheticId/view',400,'production'),
   'https://drive.google.com/thumbnail?id=SyntheticId&sz=w400');
  assert.equal(movementAIIdsAllowed('production','MOVE-123','MOVED-456'),true);
  assert.equal(movementAIIdsAllowed('production','UAT-TRANSFER-AI-DEMO','MOVED-456'),false);
  assert.equal(movementAIIdsAllowed('production','MOVE-123','bad/id'),false);
  assert.equal(movementAIIdsAllowed('preview','MOVE-123','MOVED-456'),false);
 } finally {
  for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];
  Object.assign(process.env,saved);
 }
});

test('old Movement and Orders names work during the rename and an explicit new flag takes precedence',()=>{
 const saved={...process.env};
 try {
  for(const k of Object.keys(process.env))if(k.startsWith('AI_')||k==='STOCK_UAT_HOSTED_BROWSER')delete process.env[k];
  Object.assign(process.env,{
   VERCEL_ENV:'production',STOCK_MOVEMENT_AI_ENABLED:'true',STOCK_MOVEMENT_AI_ORIGIN:'https://inventra.example.com',
   STOCK_MOVEMENT_AI_URL:'https://bridge.example.com/movement-suggestions',STOCK_MOVEMENT_AI_TOKEN:'d'.repeat(64),
   STOCK_ORDER_IMAGE_SEARCH_ENABLED:'true',
  });
  assert.equal(movementAIConnection()?.endpoint.pathname,'/movement-suggestions');
  assert.equal(orderImageSearchConnection()?.endpoint.pathname,'/order-photo-search');
  process.env.AI_ORDER_PHOTO_SEARCH_ENABLED='false';
  assert.equal(orderImageSearchConnection(),undefined);
  process.env.AI_MOVEMENT_ENABLED='false';
  assert.equal(movementAIConnection(),undefined);
 } finally {
  for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];
  Object.assign(process.env,saved);
 }
});

test('the JSON switch enables Movement and Orders independently and rejects invalid values',()=>{
 const saved=process.env;
 process.env={
  VERCEL_ENV:'production',AI_MOVEMENT_ORIGIN:'https://inventra.example.com',
  AI_MOVEMENT_URL:'https://bridge.example.com/movement-suggestions',AI_MOVEMENT_TOKEN:'d'.repeat(64),
  AI_MOVEMENT_ENABLED:'true',AI_ORDER_PHOTO_SEARCH_ENABLED:'true',
 };
 try {
  process.env.AI_FEATURE=JSON.stringify({movement:false,order_photo_search:true});
  assert.equal(movementAIConnection(),undefined);
  assert.equal(orderImageSearchConnection()?.endpoint.pathname,'/order-photo-search');
  process.env.AI_FEATURE=JSON.stringify({movement:true});
  assert.equal(movementAIConnection()?.endpoint.pathname,'/movement-suggestions');
  assert.equal(orderImageSearchConnection(),undefined);
  for(const value of ['{','[]','null','{"movement":"true","order_photo_search":1}']) {
   process.env.AI_FEATURE=value;
   assert.equal(movementAIConnection(),undefined);
   assert.equal(orderImageSearchConnection(),undefined);
  }
 } finally {
  process.env=saved;
 }
});

test('production HTTP configuration and guards reject unapproved requests before model or database access',async()=>{
 const route=require('../../src/app/api/movements/[id]/items/[itemId]/product-suggestion/route.ts');
 const reverse=require('../../src/app/api/products/[id]/movement-suggestions/route.ts');
 const saved={...process.env}, oldFetch=global.fetch;
 const origin='https://inventra.example.com', identity='6b3a71df-6586-4fc0-9da7-2ed384f5941a';
 const commit='a'.repeat(40), ref='syntheticproductionx', project='prj_Synthetic';
 const host='aws-1-ap-northeast-1.pooler.supabase.com';
 const ctx={params:Promise.resolve({id:'MOVE-123',itemId:'MOVED-456'})};
 const endpoint=origin+'/api/movements/MOVE-123/items/MOVED-456/product-suggestion';
 const get=()=>route.GET(new Request(endpoint),ctx);
 try{
  for(const k of Object.keys(process.env))if(k.startsWith('STOCK_'))delete process.env[k];
  global.fetch=()=>assert.fail('A rejected request cannot reach a model');
  Object.assign(process.env,{
   VERCEL_ENV:'production',VERCEL_PROJECT_ID:project,VERCEL_GIT_COMMIT_SHA:commit,STOCK_STORAGE:'supabase',
   STOCK_PRODUCTION_ENABLED:'true',STOCK_TARGET_ISOLATION_ID:identity,
   STOCK_DATABASE_URL:`postgresql://stock_prod_runtime.${ref}:synthetic@${host}:6543/postgres`,
   STOCK_PRODUCTION_RELEASE_JSON:JSON.stringify({version:1,projectRef:ref,isolationId:identity,databaseHost:host,
    connectionMode:'transaction',runtimeUser:'stock_prod_runtime',vercelProjectId:project,sourceCommit:commit,accessPolicy:'legacy-as-is'}),
   AI_MOVEMENT_ENABLED:'true',AI_MOVEMENT_ORIGIN:origin,
   AI_MOVEMENT_URL:'https://testbridge.trycloudflare.com/movement-suggestions',
   AI_MOVEMENT_TOKEN:'d'.repeat(64),AI_MOVEMENT_ALLOW_QUICK_TUNNEL:'true',
  });
  const ready=await get();
  assert.equal(ready.status,200);
  assert.deepEqual(await ready.json(),{enabled:true});
  const post=(caller,body,c=ctx)=>route.POST(new Request(endpoint,{method:'POST',headers:{origin:caller},...(body?{body}:{})}),c);
 const more=(ids)=>route.POST(new Request(endpoint+'?'+new URLSearchParams(ids.map(id=>['seen',id])),{method:'POST',headers:{origin}}),ctx);
  assert.equal((await post('https://external.invalid')).status,403);
  assert.equal((await post(origin,'{}')).status,400);
 for(const ids of [['1','1'],['https://example.invalid'],['9223372036854775808'],Array.from({length:31},(_,i)=>String(i+1))]) {
  assert.equal((await more(ids)).status,400);
 }
  const product={params:Promise.resolve({id:'9007199254740993'})};
  const searchUrl=origin+'/api/products/9007199254740993/movement-suggestions';
  assert.deepEqual(await (await reverse.GET(new Request(searchUrl),product)).json(),{enabled:true});
  assert.equal((await reverse.POST(new Request(searchUrl,{method:'POST',headers:{origin:'https://external.invalid'}}),product)).status,403);
  assert.equal((await reverse.POST(new Request(searchUrl,{method:'POST',headers:{origin},body:'{"references":["https://invalid.example"]}'}),product)).status,400);
  assert.equal((await reverse.POST(new Request(searchUrl+'?before=bad%20cursor',{method:'POST',headers:{origin}}),product)).status,400);
  assert.equal((await post(origin,undefined,{params:Promise.resolve({id:'UAT-TRANSFER-AI-DEMO',itemId:'UAT-TRANSFER-AI-ITEM'})})).status,404);
  process.env.VERCEL_GIT_COMMIT_SHA='b'.repeat(40);
  assert.equal((await get()).status,401,'Unbound deployment cannot advertise production AI');
  assert.equal((await more(['1','9223372036854775807'])).status,503,'Valid IDs proceed to the release binding guard');
  assert.equal((await reverse.POST(new Request(searchUrl,{method:'POST',headers:{origin}}),product)).status,503);
  assert.equal((await post(origin)).status,503);
  // Vercel represents an empty POST as a present, immediately closed stream.
  const streamRequest=bytes=>new Request(endpoint,{
   method:'POST',headers:{origin,'Content-Length':'0'},duplex:'half',
   body:new ReadableStream({start(controller){if(bytes)controller.enqueue(bytes);controller.close();}}),
  });
  const empty=streamRequest();
  assert.ok(empty.body);
  assert.equal((await route.POST(empty,ctx)).status,503,'Empty stream reaches the release binding guard');
  assert.equal((await route.POST(streamRequest(Buffer.from('{}')),ctx)).status,400,'Nonempty bytes are blocked even if Content-Length claims zero');
  process.env.AI_MOVEMENT_ENABLED='false';
  assert.deepEqual(await (await get()).json(),{enabled:false});
  assert.equal((await post(origin)).status,404);
 }finally{
  global.fetch=oldFetch;
  for(const k of Object.keys(process.env))if(!(k in saved))delete process.env[k];
  Object.assign(process.env,saved);
 }
});
