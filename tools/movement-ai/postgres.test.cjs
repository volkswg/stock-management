/* eslint-disable @typescript-eslint/no-require-imports -- Real route and SQL, fake authenticated bridge only. */
require('../../tests/helpers/postgres-runtime.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const { Client }=require('pg');
const { closePool }=require('../../src/infrastructure/persistence/postgres/database.ts');
const { configureTestLocations }=require('../movement-locations/test-setup.cjs');
const target=new URL(process.env.STOCK_DATABASE_URL);
assert.equal(target.hostname,'127.0.0.1');
target.username='postgres';target.password='';
const owner=new Client({connectionString:target.toString()});
const auth='Bearer '+process.env.STOCK_STAGING_AUTH_TOKEN;
const host='stock-management-synthetic-volkswgs-projects.vercel.app';
const origin='https://'+host;
const master='UAT-TRANSFER-AI-DEMO-20261207';
const ids=slot=>'UAT-TRANSFER-AI-ITEM-20261207-'+slot;
const ctx=(item, id=master)=>({params:Promise.resolve({id,itemId:ids(item)})});
const req=(slot, opts={})=>new Request(origin+'/api/movements/'+master+'/items/'+ids(slot)+'/product-suggestion'+(opts.query||''),{
 method:opts.method||'POST',headers:{origin:opts.origin||origin,...(opts.noAuth?{}:{authorization:auth})},...(opts.body?{body:opts.body}:{})
});
const {POST,GET}=require('../../src/app/api/movements/[id]/items/[itemId]/product-suggestion/route.ts');
const candidate='UAT-TRANSFER-AI-CHAIR-BLUE';
let calls=[], quota=false, mutate=false, excludeDuringRank, replyFailure, stalePhotoIndex=false;
global.fetch = async (url, request) => {
 assert.equal(url.href,'https://synthetic.trycloudflare.com/movement-suggestions');
 assert.equal(request.headers.Authorization,'Bearer '+'a'.repeat(64));
 const payload=JSON.parse(request.body);
 calls.push(payload);
 const bridgeResponse=(value,status=200)=>Response.json({
  ...value,phase:payload.phase,source:'stock-movement-bridge',challenge:request.headers['X-Stock-Movement-AI-Challenge'],
 },{status});
 if(stalePhotoIndex){
  if(payload.phase==='product-catalog')return bridgeResponse({error:'product_catalog_stale'},503);
  assert.equal(payload.phase,'clues');
  return bridgeResponse({value:{code:'TBL-222',terms:[]}});
 }
 if(quota)return new Response(null,{status:429});
 if(replyFailure) {
  const {status, ...details}=replyFailure;
  return Response.json({phase:payload.phase,source:'stock-movement-bridge',challenge:request.headers['X-Stock-Movement-AI-Challenge'],
   rawProviderMessage:'Private input https://example.invalid must never be returned',...details},{status});
 }
 if(mutate)await owner.query('UPDATE stock_operational.movement_details SET "productImageMediaId"=NULL WHERE id=$1',[ids('D')]);
 if(excludeDuringRank && payload.phase==='rank') {
  await owner.query('UPDATE stock_operational.products SET "excludeFromMovementAI"=true WHERE id=$1',[excludeDuringRank]);
 }
 const value=payload.phase==='rank' ? [payload.candidates.find(c=>c.label.includes(candidate)).id,'99999999'] :
   { code:payload.photo.endsWith('/red-label.png')?'UAT-TRANSFER-AI-CHAIR-RED':'',terms:['chair'] };
 return Response.json({value,phase:payload.phase,source:'stock-movement-bridge',challenge:request.headers['X-Stock-Movement-AI-Challenge'],usage:{inputTokens:123,outputTokens:17}});
};
test.before(async()=>{
 await owner.connect();
 await owner.query("INSERT INTO stock_operational.shops(id,name,active) VALUES('UAT-AI-TEST-SHOP','Synthetic shop',true)");
 await configureTestLocations(owner);
 await owner.query(`SELECT set_config('stock.transfer_install','reviewed-home-to-shop-transfer-v1',false),
  set_config('stock.expected_isolation_id',isolation_id::text,false),
  set_config('stock.expected_revision',(SELECT value::text FROM stock_operational.revision),false)
  FROM stock_operational.environment WHERE singleton`);
 await owner.query(fs.readFileSync('supabase/migrations/20261129153000_home_to_shop_stock_transfers.sql','utf8'));
 // The historical runner inherits the column from Product UAT.
 const {rows:[layout]}=await owner.query("SELECT EXISTS(SELECT FROM pg_attribute WHERE attrelid='stock_operational.products'::regclass AND attname='excludeFromMovementAI' AND NOT attisdropped) AS installed");
 if(!layout.installed)await owner.query(fs.readFileSync('supabase/migrations/20261215182324_product_movement_ai_exclusion.sql','utf8'));
 await owner.query('BEGIN;'+fs.readFileSync('tools/movement-ai/synthetic-fixtures.sql','utf8')+'COMMIT;');
 Object.assign(process.env,{
  VERCEL_ENV:'preview',VERCEL_URL:host,AI_MOVEMENT_PREVIEW_URL:'https://synthetic.trycloudflare.com/movement-suggestions',
  AI_MOVEMENT_PREVIEW_TOKEN:'a'.repeat(64),STOCK_UAT_HOSTED_BROWSER:'reviewed-preview-movement-ai-uat-v1',
 });
});
test.after(async()=>{await closePool();await owner.end();});
test('the real route rejects unrelated input and unknown masters before the model',async()=>{
 assert.equal((await GET(req('A',{method:'GET'}),ctx('A'))).status,200);
 assert.equal((await POST(req('A',{noAuth:true}),ctx('A'))).status,401);
 assert.equal((await POST(req('A',{origin:'https://external.invalid'}),ctx('A'))).status,403);
 assert.equal((await POST(req('A',{body:'{}'}),ctx('A'))).status,400);
 assert.equal((await POST(req('A'),ctx('A','UAT-TRANSFER-AI-NONEXISTENT'))).status,404);
 const empty=new Request(origin+'/api/movements/'+master+'/items/'+ids('A')+'/product-suggestion',{
  method:'POST',headers:{origin,authorization:auth,'Content-Length':'0'},duplex:'half',
  body:new ReadableStream({start(controller){controller.close();}}),
 });
 assert.ok(empty.body);
 assert.equal((await POST(empty,ctx('A','UAT-TRANSFER-AI-NONEXISTENT'))).status,404,
  'Valid empty POST reaches the real database lookup without invoking the bridge');
 assert.equal(calls.length,0);
});
test('database shortlist, exact SKU, ranking, caching and no movement writes',async()=>{
 const before=(await owner.query('SELECT value::text FROM stock_operational.revision')).rows[0];
 const a=await POST(req('A'),ctx('A'));
 assert.equal(a.status,200,await a.clone().text());
 const exact=await a.json();
 assert.equal(exact.suggestions[0].productCode,'UAT-TRANSFER-AI-CHAIR-RED');
 assert.equal(exact.usage.calls,1);
 const b=await POST(req('B'),ctx('B'));
 assert.equal(b.status,200,await b.clone().text());
 const ranked=await b.json();
 assert.deepEqual(ranked.suggestions.map(row=>row.productCode),[candidate]);
 assert.deepEqual(ranked.usage,{calls:2,inputTokens:246,outputTokens:34});
 const cached=await (await POST(req('B'),ctx('B'))).json();
 assert.equal(cached.reused,true);
 assert.equal(cached.usage.calls,0);
 assert.equal(calls.length,3);
 const moreRequest=()=>req('A',{query:'?seen='+exact.suggestions[0].id});
 const more=await POST(moreRequest(),ctx('A'));
 assert.equal(more.status,200,await more.clone().text());
 assert.deepEqual((await more.json()).suggestions.map(row=>row.productCode),[candidate]);
 assert.equal(calls.at(-1).phase,'rank');
 assert.ok(calls.at(-1).candidates.every(row=>row.id!==exact.suggestions[0].id));
 assert.equal((await (await POST(moreRequest(),ctx('A'))).json()).reused,true);
 assert.equal(calls.length,5,'Follow-up results have their own cache entry');
 assert.equal((await owner.query('SELECT count(*)::int FROM stock_operational.movement_details WHERE "movementMasterId"=$1 AND "productId" IS NOT NULL',[master])).rows[0].count,0);
 assert.deepEqual((await owner.query('SELECT value::text FROM stock_operational.revision')).rows[0],before);
});
test('quota and changed photo do not fall back to an unverified match',async()=>{
 quota=true;
 assert.equal((await POST(req('C'),ctx('C'))).status,429);
 quota=false;mutate=true;
 try { assert.equal((await POST(req('D'),ctx('D'))).status,409); }
 finally { mutate=false; }
});

test('production catalogue ranks matched active rows only, with no UAT leakage or arbitrary fallback',async()=>{
 const {transaction}=require('../../src/infrastructure/persistence/postgres/database.ts');
 const {readMovementAICandidates}=require('../../src/modules/inventory/infrastructure/postgres/movement-ai.ts');
 await owner.query(`INSERT INTO stock_operational.products("productCode","productName",variant,"createdBy")
 VALUES ('CHAIR-111','Folding chair','Red','synthetic'),('TBL-222','Wooden table','Brown','synthetic'),
 ('OLD-222','Archived chair','Blue','synthetic'); UPDATE stock_operational.products SET "deletedAt"=now() WHERE "productCode"='OLD-222'`);
 const read=(clues,env)=>transaction(false,()=>readMovementAICandidates(clues,env));
 const ranked=await read({code:'CHAIR-111',terms:['wooden','chair']},'production');
 assert.equal(ranked[0].productCode,'CHAIR-111');assert.equal(ranked[0].exact,true);
 assert.ok(ranked.some(row=>row.productCode==='TBL-222'&&!row.exact));
 assert.ok(ranked.every(row=>!row.productCode.startsWith('UAT-')&&row.productCode!=='OLD-222'));
 assert.deepEqual(await read({code:'NO-SUCH-SKU',terms:['no such term']},'production'),[]);
 assert.ok((await read({code:'CHAIR-111',terms:[]},'preview')).every(row=>row.productCode.startsWith('UAT-TRANSFER-AI-')));
});

test('production photo matches preserve variants and recheck active products and current media', async () => {
 const { transaction } = require('../../src/infrastructure/persistence/postgres/database.ts');
 const { readMovementSamePhoto, readMovementPhotoMatches } = require('../../src/modules/inventory/infrastructure/postgres/movement-ai.ts');
 const image = 'https://drive.google.com/file/d/SyntheticYellowStripes/view';
 const other = 'https://drive.google.com/file/d/SyntheticAnotherTop/view';
 const { rows: [media] } = await owner.query(`SELECT stock_operational.media_ref_for_url_v1($1)::text AS first,
   stock_operational.media_ref_for_url_v1($2)::text AS second`, [image, other]);
 const { rows: products } = await owner.query(`INSERT INTO stock_operational.products("productCode","productName",variant,"referenceImageMediaId","createdBy") VALUES
   ('PIC-1','เสื้อลายขวาง','S',$1,'synthetic'), ('PIC-2','เสื้อลายขวาง','M',$1,'synthetic'),
   ('PIC-ARCHIVED','Archived','L',$1,'synthetic'), ('UAT-IGNORE-PHOTO','UAT','L',$1,'synthetic'),
   ('PIC-CHANGED','Another shirt','M',$2,'synthetic') RETURNING id::text AS "productId","productCode"`, [media.first, media.second]);
 await owner.query(`UPDATE stock_operational.products SET "deletedAt"=now() WHERE "productCode"='PIC-ARCHIVED'`);
 const same = await transaction(false, () => readMovementSamePhoto(media.first));
 assert.deepEqual(same.map(p => p.productCode), ['PIC-1', 'PIC-2']);
 const ranked = [4, 3, 2, 1, 0].map(i => ({ productId: products[i].productId, imageUrl: image }));
 assert.deepEqual((await transaction(false, () => readMovementPhotoMatches(ranked))).map(p => p.productCode), ['PIC-2', 'PIC-1']);
 await owner.query('UPDATE stock_operational.products SET "excludeFromMovementAI"=true WHERE id=$1',[products[0].productId]);
 assert.deepEqual((await transaction(false, () => readMovementSamePhoto(media.first))).map(p=>p.productCode),['PIC-2']);
 assert.deepEqual((await transaction(false, () => readMovementPhotoMatches(ranked))).map(p=>p.productCode),['PIC-2']);
 const {readMovementAICandidates}=require('../../src/modules/inventory/infrastructure/postgres/movement-ai.ts');
 assert.deepEqual(await transaction(false,()=>readMovementAICandidates({code:'PIC-1',terms:[]},'production')),[]);
});

test('returns explicit photo or engine errors and never exposes upstream text or retries the bridge',async()=>{
 const before=calls.length;
 try {
  replyFailure={status:504,error:'photo_download_timeout',photoKind:'movement'};
  const download=await POST(req('C'),ctx('C'));
  assert.equal(download.status,504);
  assert.deepEqual(await download.json(),{
   error:'Google Drive timed out while downloading the movement photo, even after a retry. The AI engine was not called for this step.',
   code:'photo_download_timeout',errorSource:'photo_download',phase:'clues',
  });
  replyFailure={status:502,error:'engine_rejected',engineHttpStatus:400};
  const engine=await POST(req('C'),ctx('C'));
  assert.equal(engine.status,502);
  assert.deepEqual(await engine.json(),{
   error:'The AI engine rejected the request while reading the movement photo (HTTP 400).',
   code:'engine_rejected',errorSource:'ai_engine',phase:'clues',engineHttpStatus:400,
  });
  replyFailure={status:429,error:'engine_rate_limit',engineHttpStatus:429};
  const rate=await POST(req('C'),ctx('C'));
  assert.equal(rate.status,429);
  assert.equal((await rate.json()).errorSource,'ai_engine');
  replyFailure={status:504,error:'engine_timeout',challenge:'wrong'};
  const bad=await POST(req('C'),ctx('C'));
  assert.equal(bad.status,502);
  assert.equal((await bad.json()).errorSource,'ai_bridge');
  assert.equal(calls.length-before,4,'Each failure performs only the original request');
 } finally { replyFailure=undefined; }
});

test('Product Master scans unlinked items by cursor and reuses confirmed angles on the next search',async t=>{
 const {runProductMovementSearch}=require('../../src/modules/inventory/product-movement-search-server.ts');
 const prefix='ZZZ-PRODUCT-MATCH-FIXTURE-';
 const movement=prefix+'MASTER';
 const item=n=>prefix+String(n).padStart(3,'0');
 const source=n=>'https://drive.google.com/file/d/ReverseAngle'+n+'/view';
 const {rows:[product]}=await owner.query(`
  INSERT INTO stock_operational.products("productCode","productName","referenceImageMediaId","createdBy")
  VALUES('REVERSE-PHOTO-FIXTURE','Synthetic shirt',stock_operational.media_ref_for_url_v1($1),'synthetic')
  RETURNING id::text`,[source(0)]);
 await owner.query(`INSERT INTO stock_operational.movements(id,status,"packingDate","createdAt","updatedAt")
  VALUES($1,'created',now(),now(),now())`,[movement]);
 await owner.query(`INSERT INTO stock_operational.movement_details(id,"movementMasterId","shopId","shopName","fromLocationId","fromLocation",
  "toLocationId","toLocation",quantity,status,"productImageMediaId","createdAt","updatedAt")
  SELECT $1||lpad(number::text,3,'0'),$2,sample."shopId",sample."shopName",sample."fromLocationId",sample."fromLocation",
   sample."toLocationId",sample."toLocation",CASE WHEN number=101 THEN 12.50 ELSE 1 END,'created',
   stock_operational.media_ref_for_url_v1('https://drive.google.com/file/d/ReverseAngle'||number||'/view'),now(),now()
  FROM stock_operational.movement_details sample CROSS JOIN generate_series(1,101) AS sequence(number) WHERE sample.id=$3`,
  [prefix,movement,ids('A')]);
 const connection={endpoint:new URL('https://synthetic.trycloudflare.com/movement-suggestions'),environment:'production',
  origin:'https://inventra.example.com',token:'b'.repeat(64)};
 let lastPayload, stale;
 t.mock.method(global,'fetch',async(url,request)=>{
  assert.equal(url,connection.endpoint);
  lastPayload=JSON.parse(request.body);
  assert.equal(lastPayload.phase,'movement-catalog');
  if(stale) await owner.query('UPDATE stock_operational.movement_details SET "productId"=$1::bigint WHERE id=$2',[product.id,stale]);
  return Response.json({phase:lastPayload.phase,source:'stock-movement-bridge',challenge:request.headers['X-Stock-Movement-AI-Challenge'],
   value:{matches:[{id:'1',score:93}],unavailablePhotos:0,referenceCount:lastPayload.references.length}});
 });
 const search=before=>runProductMovementSearch(connection,product.id,before,new AbortController().signal);
 const before=(await owner.query('SELECT value::text FROM stock_operational.revision')).rows[0];
 const first=await search(null);
 assert.deepEqual(first.matches.map(match=>[match.itemId,match.quantity]),[[item(101),'12.5']]);
 assert.equal(first.scanned,100);
 assert.equal(lastPayload.candidates.length,100);
 assert.equal(first.nextBefore,item(2));
 assert.deepEqual(lastPayload.references,['https://drive.google.com/thumbnail?id=ReverseAngle0&sz=w800']);
 assert.deepEqual((await owner.query('SELECT value::text FROM stock_operational.revision')).rows[0],before);

 // A confirmed link is already stored on the movement row. Reuse that photo
 // in the next search without copying the media or touching the stock journal.
 await owner.query('UPDATE stock_operational.movement_details SET "productId"=$1::bigint WHERE id=$2',[product.id,item(101)]);
 const next=await search(first.nextBefore);
 assert.ok(next.matches.some(match=>match.itemId===item(1)));
 assert.deepEqual(lastPayload.references,[
  'https://drive.google.com/thumbnail?id=ReverseAngle0&sz=w800',
  'https://drive.google.com/thumbnail?id=ReverseAngle101&sz=w400',
 ]);
 assert.ok(!lastPayload.candidates.some(photo=>photo.includes('ReverseAngle101&')));

 stale=item(100);
 const changed=await search(null);
 assert.ok(!changed.matches.some(match=>match.itemId===stale),'A link made during model work invalidates the suggestion');
 stale=undefined;
 await owner.query('UPDATE stock_operational.movement_details SET "productId"=NULL WHERE id=$1',[item(101)]);
 await search(first.nextBefore);
 assert.ok(!lastPayload.references.some(photo=>photo.includes('ReverseAngle101&')),'Unlinking removes the reference angle');
});

test('Product Master saves the flag, keeps manual linking available and invalidates cached suggestions', async () => {
 const name='UAT-TRANSFER-AI-CHAIR-RED';
 const {rows:[product]}=await owner.query(
  'SELECT id::text, revision::text, "productCode","productName",variant,"excludeFromMovementAI" FROM stock_operational.products WHERE "productCode"=$1',
  [name],
 );
 const {id,revision,excludeFromMovementAI,...fields}=product;
 const productRoute=require('../../src/app/api/products/[id]/route.ts');
 const list=require('../../src/app/api/products/route.ts');
 const productPath=origin+'/api/products/'+id,params={params:Promise.resolve({id})};
 const save=(expectedRevision, extra)=>productRoute.PATCH(new Request(productPath,{
  method:'PATCH',headers:{authorization:auth,'Content-Type':'application/json','Idempotency-Key':'product:'+randomUUID()},
  body:JSON.stringify({...fields,expectedRevision,...extra}),
 }),params);
 assert.equal(excludeFromMovementAI,false);
 const invalid=await save(revision,{excludeFromMovementAI:'true'});
 assert.equal(invalid.status,400);
 const before=await POST(req('A'),ctx('A'));
 assert.equal((await before.json()).suggestions[0].productCode,name);
 const disabled=await save(revision,{excludeFromMovementAI:true});
 assert.equal(disabled.status,200,await disabled.clone().text());
 const excluded=(await disabled.json()).product;
 assert.equal(excluded.excludeFromMovementAI,true);
 assert.equal((await save(revision,{excludeFromMovementAI:false})).status,409);
 const oldClient=await save(excluded.revision,{});
 assert.equal(oldClient.status,200);
 const preserved=(await oldClient.json()).product;
 assert.equal(preserved.excludeFromMovementAI,true);
 const options=await list.GET(new Request(origin+'/api/products?paged=1&q='+name,{headers:{authorization:auth}}));
 assert.equal(options.status,200);
 assert.ok((await options.json()).products.some(row=>row.id===id && row.excludeFromMovementAI));
 const after=await POST(req('A'),ctx('A'));
 assert.equal(after.status,200,await after.clone().text());
 assert.ok((await after.json()).suggestions.every(row=>row.id!==id));
 const newRank=calls.findLast(call=>call.phase==='rank');
 assert.ok(newRank.candidates.every(row=>row.id!==id),'Excluded photos never reach ranking');
 const enabled=await save(preserved.revision,{excludeFromMovementAI:false});
 assert.equal(enabled.status,200);
 assert.equal((await enabled.json()).product.excludeFromMovementAI,false);
 assert.equal((await (await POST(req('A'),ctx('A'))).json()).suggestions[0].id,id);
});

test('an exclusion saved while a model call is running rejects results from the older selection', async () => {
 const {rows:[blue]}=await owner.query('SELECT id::text FROM stock_operational.products WHERE "productCode"=$1',[candidate]);
 excludeDuringRank=blue.id;
 try {
  const response=await POST(req('C'),ctx('C'));
  assert.equal(response.status,409,await response.clone().text());
  assert.match((await response.json()).error,/exclusions changed/);
 } finally {
  excludeDuringRank=undefined;
  await owner.query('UPDATE stock_operational.products SET "excludeFromMovementAI"=false WHERE id=$1',[blue.id]);
 }
});

test('a stale visual index falls back to the eligible SQL shortlist within the existing call budget', async () => {
 const {runMovementAI}=require('../../src/modules/inventory/movement-ai-server.ts');
 const prodPhoto='https://drive.google.com/file/d/FallbackFixturePhoto/view';
 await owner.query('UPDATE stock_operational.movement_details SET "productImageMediaId"=stock_operational.media_ref_for_url_v1($1) WHERE id=$2',[prodPhoto,ids('C')]);
 stalePhotoIndex=true;
 try {
  const connection={environment:'production',origin,endpoint:new URL('https://synthetic.trycloudflare.com/movement-suggestions'),token:'a'.repeat(64)};
  const before=calls.length;
  const result=await runMovementAI(connection,master,ids('C'));
  assert.deepEqual(result.suggestions.map(row=>row.productCode),['TBL-222']);
  assert.equal(result.usage.calls,1);
  assert.deepEqual(calls.slice(before).map(row=>row.phase),['product-catalog','clues']);
  assert.match(calls[before].exclusionKey,/^[0-9a-f]{64}$/);
 } finally {stalePhotoIndex=false;}
});
