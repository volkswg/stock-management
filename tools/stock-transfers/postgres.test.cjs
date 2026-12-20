/* eslint-disable @typescript-eslint/no-require-imports -- Real API/SQL acceptance on a disposable local PostgreSQL only. */
require('../../tests/helpers/postgres-runtime.cjs');
const assert=require('node:assert/strict'),{readFileSync}=require('node:fs'),{randomUUID}=require('node:crypto'),test=require('node:test');
const {Client}=require('pg');
const endpoint=new URL(process.env.STOCK_DATABASE_URL);
assert.equal(endpoint.hostname,'127.0.0.1');endpoint.username='postgres';endpoint.password='';
const owner=new Client({connectionString:endpoint.href});
const transfer=require('../../src/app/api/movements/[id]/items/[itemId]/stock-transfer/route.ts');
const movementList=require('../../src/app/api/movements/route.ts');
const movementRoute=require('../../src/app/api/movements/[id]/route.ts');
const edit=require('../../src/app/api/movements/[id]/items/[itemId]/route.ts');
const receiving=require('../../src/app/api/orders/[id]/receiving/route.ts');
const orders=require('../../src/app/api/orders/route.ts');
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
async function receive(mode='reconcile',orderId=order){
 const receiptsPath='/api/orders/'+orderId+'/receiving';
 const r=await json(receiving.GET(request(receiptsPath),ids(orderId)),200), x=r.items[0];
 return receiving.POST(request(receiptsPath,'POST',{mode,note:'Synthetic receiving test',locationId:home,
 items:[{id:x.id,revision:x.revision,expectedReceived:x.received?.quantity??'0'}]}),ids(orderId));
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

test('movement list identification counts match the detail, including after delivery and linking later',async()=>{
 const master='UAT-IDENTIFICATION-COUNT', other='UAT-IDENTIFICATION-UNMAPPED', next='UAT-IDENTIFICATION-ANOTHER-DATE';
 const code='UAT-IDENTIFICATION-ARCHIVE';
 const archived=(await owner.query('INSERT INTO stock_operational.products("productCode","productName") VALUES($1,$2) RETURNING id::text',[code,'Synthetic archived reference'])).rows[0].id;
 await owner.query('UPDATE stock_operational.products SET "deletedAt"=now() WHERE id=$1',[archived]);
 await owner.query(`
 INSERT INTO stock_operational.movements(id,"packingDate",status) VALUES
 ($1,'2027-02-10T18:05:00Z','delivered'),
 ($2,'2027-02-11T05:00:00Z','created'),
 ($3,'2027-02-11T18:05:00Z','created')
 `,[master,other,next]);
 await owner.query(`
 INSERT INTO stock_operational.movement_details
 (id,"movementMasterId","shopId","shopName","fromLocationId","toLocationId","fromLocation","toLocation",quantity,status,"productId","deletedAt")
 SELECT $1||'-'||g,$1,'UAT-TRANSFER-SHOP','UAT Transfer Shop',
   CASE WHEN g<>8 THEN $2::bigint END,CASE WHEN g<>8 THEN $3::bigint END,
   'Home','UAT Transfer Shop',2,'delivered',CASE WHEN g=6 THEN $5::bigint ELSE $4::bigint END,
   CASE WHEN g=7 THEN now() END
 FROM generate_series(1,8) AS g
 `,[master,home,shop,p,archived]);
 await owner.query(`
 INSERT INTO stock_operational.movement_details(id,"movementMasterId",quantity,status)
 VALUES($1||'-UNMAPPED',$1,1,'created')
 `,[other]);
 const list='/api/movements?date=2027-02-11';
 const read=async path=>(await json(movementList.GET(request(path)),200)).records;
 const beforeStock=await stock();
 const base=await read(list), decorated=await read(list+'&includeIdentification=1');
 const confirmed=decorated.find(row=>row.id===master);
 assert.equal(confirmed.status,'delivered');
 assert.equal(confirmed.itemCount,7,'Legacy items remain in ordinary totals');
 assert.deepEqual(confirmed.identification,{identified:5,total:6});
 assert.ok(decorated.some(row=>row.id===other&&!Object.hasOwn(row,'identification')));
 assert.ok(!decorated.some(row=>row.id===next));
 assert.deepEqual(decorated.map(record=>{const row={...record};delete row.identification;return row;}),base);
 assert.ok(base.every(row=>!Object.hasOwn(row,'identification')));

 const detail=(await json(movementRoute.GET(request('/api/movements/'+master),ids(master)),200)).packing;
 assert.equal(Object.keys(detail).length,6);
 assert.equal(Object.values(detail).filter(value=>value?.active).length,5);
 assert.equal(detail[master+'-6'].active,false);
 const item=master+'-6';
 const relinked=(await json(call(item,cmd(await review(item,master),'link',{productId:p}),undefined,master),200)).review;
 assert.equal(relinked.delivered,true);
 assert.deepEqual((await read(list+'&includeIdentification=1')).find(row=>row.id===master).identification,{identified:6,total:6});
 assert.deepEqual(await stock(),beforeStock,'Changing identification does not post stock');
});

test('Product Master lists only current item links, keeps unposted items, and pages by creation time and item ID', async () => {
 const master='UAT-LINKED-MOVEMENTS', noDate=master+'-NO-DATE', removed=master+'-DELETED';
 const photoUrl='https://drive.google.com/file/d/UAT_LINKED_MOVEMENT_PHOTO/view?resourcekey=0-Sample';
 const media=(await owner.query(`INSERT INTO stock_operational.media(provider,"providerFileId","sourceUrl")
   VALUES ('google_drive','UAT_LINKED_MOVEMENT_PHOTO',$1) RETURNING id`, [photoUrl])).rows[0].id;
 const product=(await owner.query(`INSERT INTO stock_operational.products("productCode","productName")
   VALUES ('UAT-TRANSFER-LINKED-READ', 'Synthetic linked product') RETURNING id::text`)).rows[0].id;
 await owner.query(`INSERT INTO stock_operational.movements(id,"packingDate","createdAt","updatedAt","deletedAt") VALUES
   ($1,'2027-02-12T18:05:00.123456Z','2026-01-02','2026-01-02',NULL),
   ($2,'legacy value without a date','2026-01-01','2026-01-01',NULL),
   ($3,NULL,'2026-01-03','2026-01-03',now())`, [master,noDate,removed]);
 await owner.query(`INSERT INTO stock_operational.movement_details
   (id,"movementMasterId","shopId","shopName","fromLocationId","toLocationId","fromLocation","toLocation",quantity,status,"productId","deletedAt","productImageMediaId")
   SELECT $1||'-'||lpad(g::text,2,'0'),
     CASE g WHEN 1 THEN $2 WHEN 25 THEN $3 ELSE $1 END,
     'UAT-TRANSFER-SHOP','UAT Transfer Shop',$4::bigint,$5::bigint,'Home','',
     CASE WHEN g=2 THEN 1.125 WHEN g<>1 THEN 3 END,CASE WHEN g=22 THEN 'delivered' ELSE 'created' END,
     CASE g WHEN 23 THEN NULL WHEN 24 THEN $7::bigint ELSE $6::bigint END,CASE WHEN g=26 THEN now() END,
     CASE WHEN g=22 THEN $8::uuid END
   FROM generate_series(1,26) AS g`, [master,noDate,removed,home,shop,product,p,media]);
 await owner.query('UPDATE stock_operational.products SET "deletedAt"=now() WHERE id=$1',[product]);

 const v=()=>scalar('SELECT value::text AS v FROM stock_operational.revision WHERE singleton');
 const revision=await v();
 const url='/api/products/'+product+'/inventory';
 const view=url+'?view=linked-movements';
 const read=async url=>(await json(inventory.GET(request(url),ids(product)),200)).linkedMovements;
 await json(inventory.GET(request(view,'GET',undefined,'','wrong'),ids(product)),401);
 await json(inventory.GET(request(view+'&before='),ids(product)),400);
 await json(inventory.GET(request(view),ids('9223372036854775808')),400);
 assert.deepEqual(await json(inventory.GET(request(url),ids(product)),200),{inventory:{balances:[],transfers:[]},stockEditRows:[]});
 const first=await read(view), second=await read(view+'&before='+encodeURIComponent(first.nextBefore));
 assert.equal(first.records.length,20);
 assert.equal(first.nextBefore,master+'-03');
 assert.equal(first.totalQuantity,'61.125','Includes quantities after the first page and excludes missing, deleted, and other products');
 assert.deepEqual(first.records[0],{itemId:master+'-22',movementId:master,shopKey:'UAT-TRANSFER-SHOP',
   packingDate:'2027-02-12T18:05:00.123456Z',from:'Home',to:'UAT Transfer Shop',quantity:'3',delivered:true,imageUrl:photoUrl});
 const detail=await json(movementRoute.GET(request('/api/movements/'+master),ids(master)),200);
 assert.equal(detail.records.find(row=>row.movementId===master+'-22').productImageUrl,first.records[0].imageUrl);
 assert.ok(second.records.every(row=>row.imageUrl===null));
 assert.deepEqual(second.records.map(r=>[r.itemId,r.delivered,r.quantity]),[[master+'-02',false,'1.125'],[master+'-01',false,null]]);
 assert.equal(second.records[1].packingDate,'legacy value without a date');
 assert.equal(second.nextBefore,null);
 assert.equal(second.totalQuantity,null);
 assert.equal(new Set([...first.records,...second.records].map(r=>r.itemId)).size,22);
 assert.deepEqual(await read(view+'&before='+master+'-24'),{records:[],nextBefore:null,totalQuantity:null});
 const emptyId='9223372036854775807';
 assert.deepEqual((await json(inventory.GET(request('/api/products/'+emptyId+'/inventory?view=linked-movements'),ids(emptyId)),200)).linkedMovements,
   {records:[],nextBefore:null,totalQuantity:'0'});
 assert.equal(await v(),revision,'Reading movement links does not change revision or stock');

 const item=master+'-22', snapshot=await review(item,master), key='transfer:'+randomUUID();
 const unlink=cmd(snapshot,'unlink',{expectedProductId:product});
 await json(call(item,cmd(snapshot,['unlink'],{expectedProductId:product}),undefined,master),400);
 await json(call(item,cmd(snapshot,'unlink',{expectedProductId:p}),undefined,master),409);
 await json(call(item,{...unlink,revision:String(BigInt(snapshot.revision)+1n)},undefined,master),409);
 await json(call(item,unlink,'',master),428);
 const [changed,replay]=await Promise.all([json(call(item,unlink,key,master),200),json(call(item,unlink,key,master),200)]);
 assert.deepEqual(changed,replay);
 assert.equal(changed.review.productId,null);
 assert.equal(changed.review.last,null);
 await json(call(item,unlink,undefined,master),409);
 const after=await read(view);
 assert.equal(after.totalQuantity,'58.125');
 assert.ok(!after.records.some(row=>row.itemId===item));
 const detailAfter=await json(movementRoute.GET(request('/api/movements/'+master),ids(master)),200);
 const beforeItem={...detail.records.find(row=>row.movementId===item)}, afterItem={...detailAfter.records.find(row=>row.movementId===item)};
 delete beforeItem.updatedAt;delete afterItem.updatedAt;
 assert.deepEqual(afterItem,beforeItem);
 assert.equal(detailAfter.packing[item],null);
 assert.deepEqual((await json(inventory.GET(request(url),ids(product)),200)).inventory,{balances:[],transfers:[]});
});

test('delivery allows identification later but still requires quantity, and only posting moves stock',async()=>{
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
 await owner.query('UPDATE stock_operational.movement_details SET quantity=NULL WHERE id=$1',[draft]);
 assert.match((await json(deliver(),409)).error,/quantity/i);
 assert.equal((await review(draft,draftMaster)).delivered,false);
 await owner.query('UPDATE stock_operational.movement_details SET quantity=3 WHERE id=$1',[draft]);
 const result=await json(deliver(),200);
 assert.equal(result.movementMaster.status,'delivered');
 assert.equal(result.records[0].status,'delivered');
 assert.equal((await json(movementRoute.GET(request(draftPath),ids(draftMaster)),200)).packing[draft],null);
 const unlinked=await review(draft,draftMaster);
 assert.equal(unlinked.last,null);
 assert.match((await json(call(draft,cmd(unlinked,'post'),undefined,draftMaster),409)).error,/Link an active Product Master/);
 const demo=await scalar(`SELECT id::text AS v FROM stock_operational.products WHERE "productCode"='UAT-TRANSFER-DEMO'`);
 await json(await receive('reconcile','UAT-TRANSFER-DEMO-ORDER'),200);
 const demoStock=async()=>(await json(inventory.GET(request('/api/products/'+demo+'/inventory'),ids(demo)),200)).inventory;
 const before=await demoStock();
 const linkedReview=(await json(call(draft,cmd(unlinked,'link',{productId:demo}),undefined,draftMaster),200)).review;
 assert.equal(linkedReview.delivered,true);
 assert.equal(linkedReview.last,null);
 assert.equal(linkedReview.available,'10');
 assert.deepEqual(await demoStock(),before);
 const linked=await json(movementRoute.GET(request(draftPath),ids(draftMaster)),200);
 assert.equal(linked.packing[draft].id,demo);
 assert.equal(linked.packing[draft].active,true);
 assert.match(linked.packing[draft].label,/UAT Transfer Demo Chair/);
 const posted=(await json(call(draft,cmd(linkedReview,'post'),undefined,draftMaster),200)).review;
 assert.equal(posted.last.quantity,'3');
 const after=await demoStock();
 assert.equal(after.transfers.length,1);
 assert.equal(after.balances.find(row=>row.locationId===home).quantity,'7');
 assert.equal(after.balances.find(row=>row.locationId===shop).quantity,'3');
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
 assert.match((await json(call(three,cmd(results[0].review,'unlink',{expectedProductId:p})),409)).error,/Reverse the posted transfer/);
 assert.equal((await review(three)).productId,p);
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
 const stockAfterReverse=await stock();
 const unlinked=await json(call(three,cmd(reverse.review,'unlink',{expectedProductId:p})),200);
 assert.equal(unlinked.review.productId,null);
 assert.equal(unlinked.review.last.reversesId,first);
 assert.deepEqual(await stock(),stockAfterReverse);
 await link(eight2);
 const [a,b]=await Promise.all([review(eight1),review(eight2)]);
 const responses=await Promise.all([call(eight1,cmd(a,'post')),call(eight2,cmd(b,'post'))]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
 assert.deepEqual(await balance(),['2','8']);assert.equal((await stock()).transfers.length,3);
});
test('Orders show a linked product’s delivered shop movement without any stock posting',async()=>{
  const product=(await owner.query(`
    INSERT INTO stock_operational.products("productName") VALUES ('Synthetic badge product') RETURNING id::text
  `)).rows[0].id;
  const otherWarehouse=(await owner.query(`
    INSERT INTO stock_operational.stock_locations(name,type) VALUES ('Badge warehouse','warehouse') RETURNING id::text
  `)).rows[0].id;
  await owner.query(`
    INSERT INTO stock_operational.orders(id,status) VALUES ('MOVED-BADGE-ORDER-A','complete'),('MOVED-BADGE-ORDER-B','complete');
    INSERT INTO stock_operational.movements(id,status) VALUES ('MOVED-BADGE-MASTER','delivered');
  `);
  await owner.query(`
    INSERT INTO stock_operational.order_items ("orderId","productCode","productId") VALUES
      ('MOVED-BADGE-ORDER-A','LINKED-A',$1),('MOVED-BADGE-ORDER-A','UNLINKED',NULL),
      ('MOVED-BADGE-ORDER-B','LINKED-B',$1);
    `,[product]);
  await owner.query(`
    INSERT INTO stock_operational.movement_details
      (id,"movementMasterId","productId","fromLocationId","toLocationId",quantity,status,"deletedAt") VALUES
      ('MOVED-BADGE-WAREHOUSE','MOVED-BADGE-MASTER',$1,$2,$3,1,'delivered',NULL),
      ('MOVED-BADGE-SHOP-DRAFT','MOVED-BADGE-MASTER',$1,$2,$4,1,'created',NULL),
      ('MOVED-BADGE-SHOP-UNLINKED','MOVED-BADGE-MASTER',NULL,$2,$4,1,'delivered',NULL),
      ('MOVED-BADGE-SHOP-DELETED','MOVED-BADGE-MASTER',$1,$2,$4,1,'delivered',now()),
      ('MOVED-BADGE-NO-DESTINATION','MOVED-BADGE-MASTER',$1,NULL,NULL,1,'delivered',NULL);
  `,[product,home,otherWarehouse,shop]);
  const url='/api/orders?page=1&query=MOVED-BADGE-ORDER-';
  const read=async (includeStatus=true)=>{
    const page=await json(orders.GET(request(url+(includeStatus?'&includeProductLinkStatus=1':''))),200);
    assert.equal(page.total,2);
    return page.orders.flatMap(o=>[...o.productImages,...(o.productsWithoutImages??[])]);
  };
  const badges=async()=> (await read()).filter(item=>item.movedToShop===true).map(item=>item.productCode).sort();
  assert.deepEqual(await badges(),[],'A delivered parent, warehouse, missing destination and deleted or unlinked items do not qualify');
  await owner.query(`
    UPDATE stock_operational.movement_details SET status='delivered' WHERE id='MOVED-BADGE-SHOP-DRAFT';
  `);
  assert.equal(await scalar(`
    SELECT count(*)::int AS v FROM stock_operational.stock_transfer_postings WHERE "movementItemId"='MOVED-BADGE-SHOP-DRAFT'
  `),0);
  assert.deepEqual(await badges(),['LINKED-A','LINKED-B'],'Both orders reflect the same delivered product');
  assert.ok((await read(false)).every(item=>!Object.hasOwn(item,'movedToShop')));
  await owner.query(`
    WITH posting AS (
      INSERT INTO stock_operational.stock_transfer_postings
        ("movementItemId","productId","fromLocationId","toLocationId",quantity)
      VALUES ('MOVED-BADGE-SHOP-DRAFT',$1,$2,$3,1) RETURNING *
    ) INSERT INTO stock_operational.stock_transfer_postings
      ("movementItemId","productId","fromLocationId","toLocationId",quantity,"reversesId",note)
    SELECT "movementItemId","productId","toLocationId","fromLocationId",quantity,id,'Synthetic reversal' FROM posting;
  `,[product,home,shop]);
  assert.deepEqual(await badges(),['LINKED-A','LINKED-B'],'Stock reversal does not change the recorded delivery');
  await owner.query(`UPDATE stock_operational.movement_details SET "productId"=NULL WHERE id='MOVED-BADGE-SHOP-DRAFT';`);
  assert.deepEqual(await badges(),[],'Unlinking the delivered item clears the badge');
  await owner.query(`UPDATE stock_operational.movement_details SET "productId"=$1 WHERE id='MOVED-BADGE-SHOP-DRAFT';`,[product]);
  await owner.query(`UPDATE stock_operational.movements SET "deletedAt"=now() WHERE id='MOVED-BADGE-MASTER';`);
  assert.deepEqual(await badges(),[]);
});

test('the ledger is private and runtime cannot overwrite or remove history',async()=>{
 const perms=(await owner.query(`SELECT has_table_privilege('anon','stock_operational.stock_transfer_postings','SELECT') AS anonymous,
 has_table_privilege('authenticated','stock_operational.stock_transfer_postings','SELECT,INSERT,UPDATE,DELETE') AS authenticated,
 has_table_privilege('stock_runtime','stock_operational.stock_transfer_postings','UPDATE,DELETE,TRUNCATE') AS editable`)).rows[0];
 assert.deepEqual(perms,{anonymous:false,authenticated:false,editable:false});
});

test('bulk destination is one guarded, retry-safe edit of selected undelivered items only', async()=>{
 const destination=require('../../src/app/api/movements/[id]/destination/route.ts');
 const master='UAT-DESTINATION-MASTER', a='UAT-DESTINATION-A', b='UAT-DESTINATION-B', delivered='UAT-DESTINATION-D', foreign='UAT-DESTINATION-X';
 const from='UAT-TRANSFER-SHOP', to='UAT-DESTINATION-SHOP', inactive='UAT-DESTINATION-INACTIVE';
 const url='/api/movements/'+master+'/destination';
 const get=(auth=token)=>destination.GET(request(url,'GET',undefined,'',auth),ids(master));
 const save=(body,key,auth=token)=>destination.PATCH(request(url,'PATCH',body,key,auth),ids(master));
 assert.deepEqual(await json(get(),200),{available:false,shops:[],items:[],stockEditRows:[]});
 const migration=readFileSync('tools/migration/operator/20261204120000_movement_destination_edit.sql','utf8');
 const isolation=(await scalar('SELECT isolation_id::text AS v FROM stock_operational.environment WHERE singleton'));
 await assert.rejects(owner.query(migration));await owner.query('ROLLBACK');
 await owner.query(`SET stock.expected_isolation_id='${isolation}'; SET stock.movement_destination_edit='reviewed-v1';`+migration);
 assert.equal(await scalar(`SELECT has_column_privilege('stock_runtime','stock_operational.movement_details','toLocationId','UPDATE') AS v`),true);
 assert.equal(await scalar(`SELECT has_column_privilege('stock_runtime','stock_operational.movement_details','fromLocationId','UPDATE') AS v`),false);
 await owner.query(`
 INSERT INTO stock_operational.shops(id,name,active) VALUES
 ('UAT-DESTINATION-SHOP','Destination Shop',true),('UAT-DESTINATION-INACTIVE','Inactive Shop',false);
 INSERT INTO stock_operational.stock_locations(name,type,"shopId") VALUES
 ('Destination counter','shop','UAT-DESTINATION-SHOP'),('Inactive counter','shop','UAT-DESTINATION-INACTIVE');
 INSERT INTO stock_operational.movements(id,status) VALUES ('UAT-DESTINATION-MASTER','created'),('UAT-DESTINATION-OTHER','created');`);
 await owner.query(`
 INSERT INTO stock_operational.movement_details(id,"movementMasterId","shopId","shopName","fromLocationId","toLocationId","fromLocation","toLocation",quantity,remark,status,"productId","stockCounted")
 SELECT x.id,x.master,'UAT-TRANSFER-SHOP','UAT Transfer Shop',f.id,t.id,f.name,t.name,2,'keep note',x.status,$1::bigint,true
 FROM (VALUES ('UAT-DESTINATION-A','UAT-DESTINATION-MASTER','created'),
 ('UAT-DESTINATION-B','UAT-DESTINATION-MASTER','created'),('UAT-DESTINATION-D','UAT-DESTINATION-MASTER','delivered'),
 ('UAT-DESTINATION-X','UAT-DESTINATION-OTHER','created')) x(id,master,status)
 CROSS JOIN stock_operational.movement_location_settings s
 JOIN stock_operational.stock_locations f ON f.id=s."defaultSourceLocationId"
 CROSS JOIN stock_operational.stock_locations t WHERE t."shopId"='UAT-TRANSFER-SHOP';`,[p]);
 await json(get('wrong'),401);
 const options=await json(get(),200);
 assert.deepEqual(options.items.map(x=>x.id),[a,b]);
 assert.ok(options.shops.some(x=>x.id===to));
 assert.ok(!options.shops.some(x=>x.id===inactive));
 assert.match((await json(call(a,cmd(await review(a,master),'post'),undefined,master),409)).error,/Mark the movement delivered/);
 const before=(await stock()).transfers;
 const body={shopId:to,sourceShopId:from,items:options.items.map(({id,revision})=>({id,revision}))};
 await json(save(body,'','wrong'),401);
 await json(save(body,''),428);
 await json(save({...body,shopId:from}),400);
 await json(save({...body,items:[body.items[0],body.items[0]]}),400);
 await json(save({...body,shopId:inactive}),409);
 let refused=await json(save({...body,items:[body.items[0],{id:foreign,revision:'1'}]}),409);
 assert.equal(refused.itemId,foreign);
 refused=await json(save({...body,items:[body.items[0],{id:delivered,revision:'1'}]}),409);
 assert.equal(refused.itemId,delivered);
 await owner.query('UPDATE stock_operational.movement_details SET remark=$2 WHERE id=$1',[b,'updated note']);
 refused=await json(save(body),409);assert.equal(refused.itemId,b);
 const unchanged=await json(get(),200);
 assert.deepEqual(unchanged.items.map(x=>x.shopId),[from,from]);
 const latest={...body,items:unchanged.items.map(({id,revision})=>({id,revision}))};
 const key='destination:'+randomUUID();
 const [first,replay]=await Promise.all([json(save(latest,key),200),json(save(latest,key),200)]);
 assert.deepEqual(first,replay);
 assert.deepEqual(first.movedIds,[a,b]);
 await json(save({...latest,shopId:inactive},key),409);
 const rows=(await owner.query('SELECT id,"shopId","shopName","toLocation","fromLocationId"::text,"productId"::text,remark,quantity::text,"stockCounted" FROM stock_operational.movement_details WHERE id=ANY($1::text[]) ORDER BY id',[[a,b,delivered,foreign]])).rows;
 assert.deepEqual(rows.map(r=>[r.id,r.shopId]),[[a,to],[b,to],[delivered,from],[foreign,from]]);
 assert.deepEqual(rows.slice(0,2).map(r=>[r.shopName,r.toLocation,r.fromLocationId,r.productId,r.quantity,r.stockCounted]),Array(2).fill(['Destination Shop','Destination counter',home,p,'2',true]));
 assert.deepEqual(rows.slice(0,2).map(r=>r.remark),['keep note','updated note']);
 assert.deepEqual((await stock()).transfers,before);
 await owner.query('REVOKE UPDATE ("toLocationId") ON stock_operational.movement_details FROM stock_runtime');
 assert.equal((await json(get(),200)).available,false);
});

test('Movement product search pages through matching active products in stable timestamp and ID order',async()=>{
 const prefix='UAT-PICKER-%';
 const candidates=(await owner.query(`
  INSERT INTO stock_operational.products("productCode","productName",variant,"createdAt","deletedAt")
  SELECT $1||i,'Synthetic catalogue result',i::text,'2026-12-08T00:00:00Z'::timestamptz+
    CASE WHEN i%2=0 THEN interval '1 microsecond' ELSE interval '0' END,
    CASE WHEN i IN (7,36,65) THEN now() END
  FROM generate_series(1,68) i
  RETURNING id::text,variant,"deletedAt"
 `,[prefix])).rows;
 await owner.query(`INSERT INTO stock_operational.products("productCode","productName") VALUES ('UAT-PICKER-NO-MATCH','Do not match literal percent')`);
 const valid=candidates.filter(row=>row.deletedAt===null).sort((a,b)=>{
  const av=Number(a.variant),bv=Number(b.variant);
  return (av%2)-(bv%2)||bv-av;
 }).map(row=>row.id);
 const list=require('../../src/app/api/products/route.ts');
 const base='/api/products?q='+encodeURIComponent(prefix.toLowerCase());
 const nameSearch='/api/products?q='+encodeURIComponent('CaTaLoGuE ReSuLt');
 const page=async (after='',query=base)=>json(list.GET(request(query+'&paged=1'+after)),200);
 const first=await page();
 assert.deepEqual(first.products.map(row=>row.id),valid.slice(0,30));
 assert.equal(first.nextCursor,valid[29]);
 const legacy=await json(list.GET(request(base)),200);
 assert.deepEqual(legacy,{products:first.products,stockEditRows:[]});
 assert.deepEqual(await page('',nameSearch),first,'Mixed-case text from the middle of a name finds the same matching items');
 assert.deepEqual((await json(list.GET(request(nameSearch)),200)).products,[],'Unpaged callers still match from the beginning');
 // An archived boundary still anchors the next result page.
 await owner.query('UPDATE stock_operational.products SET "deletedAt"=now() WHERE id=$1',[first.nextCursor]);
 const second=await page('&after='+first.nextCursor,nameSearch);
 assert.deepEqual(second.products.map(row=>row.id),valid.slice(30,60));
 assert.equal(second.nextCursor,valid[59]);
 const third=await page('&after='+second.nextCursor,nameSearch);
 assert.deepEqual(third.products.map(row=>row.id),valid.slice(60));
 assert.equal(third.nextCursor,null);
 await json(list.GET(request(base+'&paged=1&after=9223372036854775808')),400);
 assert.deepEqual(await json(list.GET(request('/api/products?paged=1&q=UAT-PICKER-NO-SUCH-PRODUCT')),200),{products:[],nextCursor:null,stockEditRows:[]});
});

test('Movement name contains matches Thai and treats percent, underscore and backslash literally',async()=>{
 const special='ตัวอย่างเสื้อผ้าฝ้าย 50%_off'+String.fromCharCode(92)+'shirt';
 const decoy='ตัวอย่างเสื้อ 500Xoffshirt';
 await owner.query(`INSERT INTO stock_operational.products("productCode","productName") VALUES ('PICKER-CODE-NEW-A',$1),('PICKER-CODE-NEW-B',$2)`,[special,decoy]);
 const list=require('../../src/app/api/products/route.ts');
 const names=async term=>(await json(list.GET(request('/api/products?paged=1&q='+encodeURIComponent(term))),200)).products.map(row=>row.productName);
 assert.deepEqual(await names('ผ้าฝ้าย'),[special]);
 assert.deepEqual(await names('50%_off'+String.fromCharCode(92)),[special]);
 assert.deepEqual(await names('CODE-NEW-'),[],'Searching within the code is not changed');
});
