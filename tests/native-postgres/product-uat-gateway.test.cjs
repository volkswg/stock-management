/* eslint-disable @typescript-eslint/no-require-imports -- Closed current-source gateway test; never real providers. */
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),ts=require('typescript'),fs=require('node:fs');
const code=ts.transpileModule(fs.readFileSync('src/proxy.ts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const aiFeatures=require('../../src/config/ai-features.ts');
const host='stock-management-synthetic-volkswgs-projects.vercel.app';
const base={VERCEL:'1',VERCEL_ENV:'preview',VERCEL_URL:host,STOCK_UAT_HOSTED_BROWSER:'reviewed-preview-product-uat-v1',STOCK_STAGING_ENABLED:'true',STOCK_TARGET_ISOLATION_ID:'160669bd-2f6f-4490-9259-bada5a1d02c4',STOCK_STAGING_AUTH_TOKEN:'synthetic-only-token-48-characters-123456789012345678',STOCK_DATABASE_URL:'postgres://stock_uat_runtime_20261122.orjnazrothkdgmzlsuto:synthetic@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres'};
function load(env){const exports={};vm.runInNewContext(code,{exports,process:{env},URL,Headers,decodeURIComponent,require(name){if(name==='@/config/ai-features')return aiFeatures;assert.equal(name,'next/server');return{NextResponse:{next:(options)=>({next:true,options}),json:(body,options)=>({body,...options})}}}});return exports.proxy;}
function req(path='/api/orders/UAT/items/1/product',method='POST',origin='https://'+host,hostname=host){return{nextUrl:new URL('https://'+hostname+path),method,headers:new Headers({host:hostname,...(origin?{origin}:{})})};}
test('ordinary staging and production retain their exact existing authorization path',()=>{assert.equal(load({})(req()).next,true);assert.equal(load({VERCEL_ENV:'production'})(req()).next,true);});
test('explicit private UAT forwards its bearer server-side only',()=>{const r=load(base)(req());assert.equal(r.next,true);assert.equal(r.options.request.headers.get('authorization'),'Bearer '+base.STOCK_STAGING_AUTH_TOKEN);assert.equal(r.headers,undefined);});
test('wrong target, production flags, local process and custom aliases fail closed',()=>{for(const change of [{VERCEL_ENV:'production'},{STOCK_PRODUCTION_ENABLED:'true'},{STOCK_PRODUCTION_RELEASE_JSON:'{}'},{STOCK_TARGET_ISOLATION_ID:'349b9289-f684-4ec5-ac22-924b2be1946b'},{VERCEL:'0'},{STOCK_DATABASE_URL:base.STOCK_DATABASE_URL.replace('orjnazrothkdgmzlsuto','hzynvirpedqnvtbifobx')}])assert.equal(load({...base,...change})(req()).status,503);assert.equal(load(base)(req(undefined,undefined,undefined,'inventra-beta-one.vercel.app')).status,503);});
test('provider, LINE, upload and unrelated writes are fenced; cross-origin saves fail',()=>{for(const [path,method]of[['/api/line/webhook','POST'],['/api/orders/with-images','POST'],['/api/sales/sync','POST'],['/api/orders/UAT/items/1/image','PATCH'],['/api/expenses','POST'],['/api/cron/loyverse-sync','GET']])assert.equal(load(base)(req(path,method)).status,405);assert.equal(load(base)(req(undefined,undefined,'https://untrusted.invalid')).status,403);});
test('required catalogue, order and shipment reads and item edits remain available',()=>{for(const[path,method]of[['/api/orders','GET'],['/api/orders/UAT','GET'],['/api/shipments','GET'],['/api/products','GET'],['/api/products/1','GET'],['/api/products/1','PATCH'],['/api/products/1','DELETE'],['/api/orders/UAT/items/1','PATCH']])assert.equal(load(base)(req(path,method)).next,true);});

test('movement preview reads are available but mutation, nested and provider routes remain fenced',()=>{for(const path of ['/api/movements','/api/movements/UAT'])for(const method of ['GET','HEAD'])assert.equal(load(base)(req(path,method)).next,true);for(const[path,method]of[['/api/movements','POST'],['/api/movements/UAT','PATCH'],['/api/movements/UAT/items/1','PATCH'],['/api/movements/UAT/items/1/image','POST'],['/api/movements/UAT/extra','GET'],['/api/line/webhook','POST']])assert.equal(load(base)(req(path,method)).status,405);});
test('receiving preview allows only its explicit reads and POST writes',()=>{for(const[path,method]of[['/api/orders/UAT/receiving','GET'],['/api/orders/UAT/receiving','POST'],['/api/stock/locations','GET'],['/api/stock/locations','POST'],['/api/products/1/stock','GET'],['/api/products/1/stock','HEAD']])assert.equal(load(base)(req(path,method)).next,true);for(const[path,method]of[['/api/orders/UAT/receiving','DELETE'],['/api/stock/locations/1','PATCH'],['/api/products/1/stock','POST'],['/api/stock/transfers','POST']])assert.equal(load(base)(req(path,method)).status,405);for(const path of ['/api/orders/UAT/receiving','/api/stock/locations'])assert.equal(load(base)(req(path,'POST','https://untrusted.invalid')).status,403);});

test('transfer preview enables only the synthetic transfer fixture routes and read-only product inventory',()=>{
 const route='/api/movements/UAT-TRANSFER-DEMO/items/UAT-TRANSFER-ITEM-D/stock-transfer';
 for(const method of ['GET','HEAD','POST'])assert.equal(load(base)(req(route,method)).next,true);
 for(const path of ['/api/movements/REAL/items/UAT-TRANSFER-ITEM-D/stock-transfer','/api/movements/UAT-TRANSFER-DEMO/items/REAL/stock-transfer'])assert.equal(load(base)(req(path,'POST')).status,405);
 assert.equal(load(base)(req(route,'POST','https://untrusted.invalid')).status,403);
 assert.equal(load(base)(req(route,'PATCH')).status,405);
 assert.equal(load(base)(req('/api/movements/UAT-TRANSFER-DRAFT','PATCH')).next,true);
 assert.equal(load(base)(req('/api/movements/UAT-TRANSFER-DEMO','PATCH')).status,405);
 assert.equal(load(base)(req('/api/products/1/inventory','GET')).next,true);
 assert.equal(load(base)(req('/api/products/1/inventory','POST')).status,405);
});

test('movement AI preview admits only synthetic movement, comparison and catalogue routes',()=>{
 const ai=load({...base,STOCK_UAT_HOSTED_BROWSER:'reviewed-preview-movement-ai-uat-v1'});
 const root='/api/movements/UAT-TRANSFER-AI-DEMO';
 const item=root+'/items/UAT-TRANSFER-AI-ITEM-A';
 for(const [path,method] of [[root,'GET'],['/api/products','GET'],[item+'/stock-transfer','GET'],[item+'/stock-transfer','POST'],[item+'/product-suggestion','GET'],[item+'/product-suggestion','POST']])assert.equal(ai(req(path,method)).next,true);
 for(const [path,method] of [['/api/movements','GET'],['/api/orders','GET'],['/api/line/webhook','POST'],[root+'/items','POST'],[item.replace('UAT-TRANSFER-AI-ITEM-A','REAL')+'/product-suggestion','POST'],[item+'/product-suggestion','PATCH'],['/api/products/1','PATCH']])assert.equal(ai(req(path,method)).status,405);
 assert.equal(ai(req(item+'/product-suggestion','POST','https://untrusted.invalid')).status,403);
 assert.equal(load(base)(req(item+'/product-suggestion','POST')).status,405);
});

test('the isolated preview can enable Orders photo search independently of Movement AI',()=>{
 const env={...base,STOCK_UAT_HOSTED_BROWSER:'reviewed-preview-movement-ai-uat-v1'};
 const order='/api/orders/photo-search';
 const movement='/api/movements/UAT-TRANSFER-AI-DEMO/items/UAT-TRANSFER-AI-ITEM-A/product-suggestion';
 const onlyOrders=load({...env,AI_FEATURE:'{"order_photo_search":true}'});
 assert.equal(onlyOrders(req(order,'POST')).next,true);
 assert.equal(onlyOrders(req(movement,'POST')).status,405);
 assert.equal(onlyOrders(req(order,'POST','https://untrusted.invalid')).status,403);
 const onlyMovement=load({...env,AI_FEATURE:'{"movement":true}',STOCK_ORDER_IMAGE_SEARCH_ENABLED:'true'});
 assert.equal(onlyMovement(req(order,'POST')).status,405);
 assert.equal(onlyMovement(req(movement,'POST')).next,true);
});
