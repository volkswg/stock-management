/* eslint-disable @typescript-eslint/no-require-imports -- Real API/SQL acceptance on a disposable local PostgreSQL only. */
require('../../tests/helpers/postgres-runtime.cjs');
const assert=require('node:assert/strict'),{readFileSync}=require('node:fs'),{randomUUID}=require('node:crypto'),test=require('node:test');
const {Client}=require('pg');
const endpoint=new URL(process.env.STOCK_DATABASE_URL);
assert.equal(endpoint.hostname,'127.0.0.1');endpoint.username='postgres';endpoint.password='';
const owner=new Client({connectionString:endpoint.href});
const transfer=require('../../src/app/api/movements/[id]/items/[itemId]/stock-transfer/route.ts');
const movementRoute=require('../../src/app/api/movements/[id]/route.ts');
const edit=require('../../src/app/api/movements/[id]/items/[itemId]/route.ts');
const receiving=require('../../src/app/api/orders/[id]/receiving/route.ts');
const inventory=require('../../src/app/api/products/[id]/inventory/route.ts');
const {closePool}=require('../../src/infrastructure/persistence/postgres/database.ts');
global.fetch=()=>{throw Error('No external providers in transfer acceptance');};
const root='https://synthetic.invalid', movement='UAT-TRANSFER-SMOKE', order='UAT-TRANSFER-SMOKE-ORDER';
const three='UAT-TRANSFER-ITEM-3',eight1='UAT-TRANSFER-ITEM-8A',eight2='UAT-TRANSFER-ITEM-8B',draft='UAT-TRANSFER-ITEM-N';
const token=process.env.STOCK_STAGING_AUTH_TOKEN;
let p,home,shop,first;
const scalar=async (sql)=>(await owner.query(sql)).rows[0]?.v;
const ids=(id,itemId)=>({params:Promise.resolve({id,itemId})});
const path=(item,master=movement)=>'/api/movements/'+master+'/items/'+item+'/stock-transfer';
function request(url,method='GET',body,key='transfer:'+randomUUID(),auth=token){
 return new Request(root+url,{method,headers:{Authorization:'Bearer '+auth,'x-stock-edit-protocol':'row-v1','Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
}
async function json(response,status){
 const res=await response, body=await res.json();assert.equal(res.status,status,JSON.stringify(body));return body;
}
const review=async (item,master=movement)=>(await json(transfer.GET(request(path(item,master)),ids(master,item)),200)).review;
const call=(item,body,key,master=movement)=>transfer.POST(request(path(item,master),'POST',body,key),ids(master,item));
const cmd=(row,mode,extra={})=>({mode,revision:row.revision,expectedPostingId:row.last?.id??null,...extra});
const link=async (item,master=movement)=>(await json(call(item,cmd(await review(item,master),'link',{productId:p}),undefined,master),200)).review;
const stock=async()=> (await json(inventory.GET(request('/api/products/'+p+'/inventory'),ids(p)),200)).inventory;
const balance=async()=>{const {balances}=await stock(), lookup=key=>balances.find(r=>r.locationId===key)?.quantity??'0';return [lookup(home),lookup(shop)];};
const receiptsPath='/api/orders/'+order+'/receiving';
async function receive(mode='reconcile'){
 const r=await json(receiving.GET(request(receiptsPath),ids(order)),200), x=r.items[0];
 return receiving.POST(request(receiptsPath,'POST',{mode,note:'Synthetic receiving test',locationId:home,
 items:[{id:x.id,revision:x.revision,expectedReceived:x.received?.quantity??'0'}]}),ids(order));
}

test.before(async()=>{
 await owner.connect();
 const {purpose,identity}=(await owner.query('SELECT purpose,isolation_id::text AS identity FROM stock_operational.environment WHERE singleton')).rows[0];
 assert.equal(purpose,'isolated-staging');assert.notEqual(identity,'349b9289-f684-4ec5-ac22-924b2be1946b');
 const namespace=`SET stock.expected_isolation_id='${identity}'; SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision;`;
 const migration=readFileSync('supabase/migrations/20261129153000_home_to_shop_stock_transfers.sql','utf8');
 const prefix="SET stock.transfer_install='reviewed-home-to-shop-transfer-v1';";
 await assert.rejects(owner.query(namespace+migration));await owner.query('ROLLBACK');
 await assert.rejects(owner.query(prefix+namespace.replace(identity,randomUUID())+migration));await owner.query('ROLLBACK');
 assert.equal(await scalar("SELECT to_regclass('stock_operational.stock_transfer_postings') IS NULL AS v"),true);
 const revision=await scalar('SELECT value::text AS v FROM stock_operational.revision WHERE singleton');
 await owner.query(prefix+namespace+migration);
 assert.equal(await scalar('SELECT value::text AS v FROM stock_operational.revision WHERE singleton'),revision);
 await owner.query(namespace+readFileSync('tools/stock-transfers/synthetic-fixtures.sql','utf8'));
 p=await scalar(`SELECT id::text AS v FROM stock_operational.products WHERE "productCode"='UAT-TRANSFER-SMOKE'`);
 shop=await scalar(`SELECT id::text AS v FROM stock_operational.stock_locations WHERE "shopId"='UAT-TRANSFER-SHOP'`);
 home=await scalar(`SELECT "defaultSourceLocationId"::text AS v FROM stock_operational.movement_location_settings WHERE singleton`);
});
test.after(async()=>{await closePool();await owner.end();});
test('authorization, idempotency and delivered-only rule reject before posting',async()=>{
 await json(transfer.GET(request(path(three),'GET',undefined,'','wrong'),ids(movement,three)),401);
 const r=await review(three);
 await json(call(three,cmd(r,'post'),''),428);
 await json(call(three,cmd(r,'post')),409);
 const draftMaster='UAT-TRANSFER-DRAFT', draftPath='/api/movements/'+draftMaster;
 const deliver=()=>{
   const req=request(draftPath,'PATCH',{status:'delivered'});
   req.headers.delete('x-stock-edit-protocol');
   return movementRoute.PATCH(req,ids(draftMaster));
 };
 assert.equal((await json(movementRoute.GET(request(draftPath),ids(draftMaster)),200)).packing[draft],null);
 await json(deliver(),409);
 assert.equal((await link(draft,draftMaster)).delivered,false);
 await json(call(draft,cmd(await review(draft,draftMaster),'post'),undefined,draftMaster),409);
 const linked=await json(movementRoute.GET(request(draftPath),ids(draftMaster)),200);
 assert.equal(linked.packing[draft].id,p);
 assert.equal(linked.packing[draft].active,true);
 assert.match(linked.packing[draft].label,/UAT Transfer Smoke Chair/);
 await json(deliver(),200);
 assert.deepEqual(await balance(),['0','0']);
});
test('a receipt supplies stock and linking alone never moves it',async()=>{
 await json(await receive(),200);
 assert.deepEqual(await balance(),['10','0']);
 const linked=await link(three);
 assert.equal(linked.productId,p);assert.equal(linked.available,'10');assert.equal(linked.last,null);
 assert.deepEqual(await balance(),['10','0']);
});
test('one atomic transfer 10/0 → 7/3 and identical retry replays exactly',async()=>{
 const r=await review(three), body=cmd(r,'post'), key='transfer:'+randomUUID();
 const results=await Promise.all([json(call(three,body,key),200),json(call(three,body,key),200)]);
 assert.deepEqual(...results);
 first=results[0].review.last.id;
 assert.deepEqual(await balance(),['7','3']);assert.equal((await stock()).transfers.length,1);
 await json(call(three,body),409);
 await json(call(three,{...body,note:'changed key intent'},key),409);
});
test('insufficient stock and receipt reversal leave quantities unchanged',async()=>{
 const row=await link(eight1);
 await json(call(eight1,cmd(row,'post')),409);
 await json(await receive('reverse'),409);
 assert.deepEqual(await balance(),['7','3']);
 await assert.rejects(owner.query("UPDATE stock_operational.movement_details SET quantity=4 WHERE id=$1",[three]),e=>e.code==='23514');
 const editReq=request(path(three).replace(/\/stock-transfer$/,''),'DELETE');
 // Use the legacy protocol on the edit request to exercise the semantic guard,
 // not the independent row-token gate.
 editReq.headers.delete('x-stock-edit-protocol');
 await json(edit.DELETE(editReq,ids(movement,three)),409);
});
test('a reasoned reversal is append-only and two concurrent withdrawals cannot overspend',async()=>{
 const row=await review(three);
 await json(call(three,cmd(row,'reverse',{note:' '})),400);
 const reverse=await json(call(three,cmd(row,'reverse',{note:'Synthetic return'})),200);
 assert.equal(reverse.review.last.reversesId,first);assert.deepEqual(await balance(),['10','0']);
 await link(eight2);
 const [a,b]=await Promise.all([review(eight1),review(eight2)]);
 const responses=await Promise.all([call(eight1,cmd(a,'post')),call(eight2,cmd(b,'post'))]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
 assert.deepEqual(await balance(),['2','8']);assert.equal((await stock()).transfers.length,3);
});
test('the ledger is private and runtime cannot overwrite or remove history',async()=>{
 const perms=(await owner.query(`SELECT has_table_privilege('anon','stock_operational.stock_transfer_postings','SELECT') AS anonymous,
 has_table_privilege('authenticated','stock_operational.stock_transfer_postings','SELECT,INSERT,UPDATE,DELETE') AS authenticated,
 has_table_privilege('stock_runtime','stock_operational.stock_transfer_postings','UPDATE,DELETE,TRUNCATE') AS editable`)).rows[0];
 assert.deepEqual(perms,{anonymous:false,authenticated:false,editable:false});
});
