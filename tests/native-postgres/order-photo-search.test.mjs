import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const origin = 'https://inventra.example.com';
const route = '/api/orders/ORDER-1/items/42/product-suggestion';
const savedPhoto = 'https://drive.google.com/file/d/SyntheticOrderPhoto/view';
const product = {id:'399',productName:'Red watering can',productCode:'CAN-RED',variant:'',imageUrl:'https://drive.google.com/file/d/SyntheticReference/view'};
const photoHelper = load('src/shared/lib/drive-photo-preview.ts',{});
const plain = value => JSON.parse(JSON.stringify(value));

function load(file, imports, globals = {}) {
 const exports = {};
 const {outputText} = ts.transpileModule(readFileSync(file,'utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
 });
 vm.runInNewContext(outputText, {
  exports, Error, URL, Response, AbortSignal, ...globals,
  require(specifier) { assert.ok(Object.hasOwn(imports,specifier),specifier); return imports[specifier]; },
 });
 return exports;
}

function setup({photos = [savedPhoto,savedPhoto], preview = false, configured = true, authorized = true} = {}) {
 const calls = [];
 let reads = 0;
 let transactionOpen = false;
 class PersistenceFailure extends Error { status = 401; }
 const database = {PersistenceFailure, async transaction(writable, work) {
  assert.equal(writable,false);
  assert.equal(transactionOpen,false);
  transactionOpen = true;
  try { return await work(); }
  finally { transactionOpen = false; }
 }};
 const inventory = 'src/modules/inventory/';
 const contracts = load(inventory+'movement-ai-contracts.ts',{});
 const application = load(inventory+'application/suggest-movement-product.ts',{'../movement-ai-contracts':contracts});
 const bridge = load(inventory+'infrastructure/movement-ai-bridge.ts',{
  'server-only':{},'node:crypto':{randomBytes},'@/shared/lib/drive-photo-preview':photoHelper,
  '../movement-ai-contracts':contracts,
 },{
  process:{env:preview?{
   VERCEL_ENV:'preview',VERCEL_URL:'stock-management-test-volkswgs-projects.vercel.app',
   STOCK_UAT_HOSTED_BROWSER:'reviewed-preview-movement-ai-uat-v1',
   STOCK_PREVIEW_MOVEMENT_AI_URL:'https://synthetic.trycloudflare.com/movement-suggestions',
   STOCK_PREVIEW_MOVEMENT_AI_TOKEN:'a'.repeat(64),
  }:{
   VERCEL_ENV:'production',STOCK_MOVEMENT_AI_ENABLED:String(configured),STOCK_MOVEMENT_AI_ORIGIN:origin,
   STOCK_MOVEMENT_AI_URL:'https://synthetic.example.com/movement-suggestions',STOCK_MOVEMENT_AI_TOKEN:'a'.repeat(64),
  }},
  async fetch(url,options) {
   assert.equal(transactionOpen,false);
   assert.equal(new URL(url).pathname,'/movement-suggestions');
   assert.equal(options.redirect,'error');
   const request = JSON.parse(options.body);
   calls.push(request);
   return Response.json({
    source:'stock-movement-bridge',challenge:options.headers['X-Stock-Movement-AI-Challenge'],
    phase:request.phase,value:request.phase==='clues'?{code:'',terms:['watering can']}:['399','7'],
   });
  },
 });
 const matcher = load(inventory+'movement-ai-server.ts',{
  'server-only':{},'@/infrastructure/persistence/postgres/database':database,
  './application/suggest-movement-product':application,'./infrastructure/movement-ai-bridge':bridge,
  './infrastructure/postgres/movement-ai':{async readMovementAICandidates(clues) {
   assert.equal(transactionOpen,true);
   assert.deepEqual(plain(clues),{code:'',terms:['watering can']});
   return [{...product,exact:false}];
  }},
 });
 const orders = load('src/modules/orders/application/product-catalogue.ts',{});
 const matching = load('src/composition/order-photo-matching.ts',{
  'server-only':{},'@/infrastructure/persistence/postgres/database':database,
  '@/modules/inventory/movement-ai-server':matcher,'@/modules/orders/product-catalogue-server':orders,
  '@/composition/order-products':{orderProducts:()=>({async read(id,itemId) {
   assert.equal(transactionOpen,true);
   assert.equal(id,preview?'UAT-ORDER-1':'ORDER-1');
   assert.equal(itemId,'42');
   return {revision:'8',imageUrl:photos[reads++]};
  }})},
 });
 const api = load('src/app/api/orders/[id]/items/[itemId]/product-suggestion/route.ts',{
  '@/composition/order-photo-matching':matching,'@/modules/inventory/movement-ai-server':matcher,
  '@/modules/orders/product-catalogue-server':orders,'@/infrastructure/persistence/postgres/database':database,
  '@/composition/postgres/route':{authorizeStaging() {if(!authorized) throw new PersistenceFailure();}},
 });
 const app = preview?'https://stock-management-test-volkswgs-projects.vercel.app':origin;
 const params = (id=preview?'UAT-ORDER-1':'ORDER-1') => ({params:Promise.resolve({id,itemId:'42'})});
 const send = ({revision='"8"',requestOrigin=app,body,id}={}) =>
  api.POST(new Request(app+route,{method:'POST',headers:{Origin:requestOrigin,'If-Match':revision},body}),params(id));
 return {send, calls, get:()=>api.GET(new Request(app+route),params()), get reads(){return reads;}};
}

test('the order route matches a saved photo against a catalogue candidate without holding a transaction during AI calls',async()=>{
 const app = setup();
 assert.deepEqual(await (await app.get()).json(),{enabled:true});
 const response = await app.send();
 assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual(await response.json(),{suggestions:[product]});
 assert.deepEqual(app.calls,[
  {phase:'clues',photo:'https://drive.google.com/thumbnail?id=SyntheticOrderPhoto&sz=w800'},
  {phase:'rank',photo:'https://drive.google.com/thumbnail?id=SyntheticOrderPhoto&sz=w800',candidates:[
   {id:'399',label:'CAN-RED · Red watering can',photo:'https://drive.google.com/thumbnail?id=SyntheticReference&sz=w400'},
  ]},
 ]);
 assert.equal(app.reads,2);
});

test('disabled, unauthorized, stale and caller-supplied photo requests cannot call the model',async()=>{
 const app = setup();
 assert.equal((await app.send({requestOrigin:'https://other.example.com'})).status,403);
 assert.equal((await app.send({body:'{"imageUrl":"https://external.example/photo"}'})).status,400);
 assert.equal((await app.send({id:'UAT-ORDER-1'})).status,404);
 assert.equal((await app.send({revision:'"7"'})).status,409);
 assert.equal(app.calls.length,0);
 assert.equal((await setup({photos:['']}).send()).status,422);
 assert.equal((await setup({configured:false}).send()).status,404);
 const preview=setup({preview:true,authorized:false});
 assert.deepEqual(await (await preview.get()).json(),{enabled:false});
 assert.equal((await preview.send()).status,401);
 assert.equal(preview.reads,0);
 const changed=setup({photos:[savedPhoto,savedPhoto+'?resourcekey=changed']});
 assert.equal((await changed.send()).status,409);
 assert.equal(changed.calls.length,2);
});
