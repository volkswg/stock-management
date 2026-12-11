/* eslint-disable @typescript-eslint/no-require-imports -- Current Orders API on a fresh synthetic localhost clone only. */
require('../../tests/helpers/postgres-runtime.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),{Client}=require('pg');
const {closePool}=require('../../src/infrastructure/persistence/postgres/database.ts');
const route=require('../../src/app/api/orders/route.ts');
const endpoint=new URL(process.env.STOCK_DATABASE_URL);
assert.equal(endpoint.hostname,'127.0.0.1');
assert.equal(process.env.STOCK_ALLOW_LOCAL_TEST_DATABASE,'true');
endpoint.username='postgres';
endpoint.password='';
const owner=new Client({connectionString:endpoint.toString()});
global.fetch=()=>{throw Error('Providers forbidden in synthetic Orders filter acceptance');};

test.before(async()=>{
 await owner.connect();
 const {rows:[identity]}=await owner.query('SELECT isolation_id::text,purpose FROM stock_operational.environment WHERE singleton');
 assert.equal(identity.purpose,'isolated-staging');
 assert.equal(identity.isolation_id,process.env.STOCK_TARGET_ISOLATION_ID);
 assert.notEqual(identity.isolation_id,'349b9289-f684-4ec5-ac22-924b2be1946b');
});
test.after(async()=>{await closePool();await owner.end();});
test('delivery filters match active items before paging, count orders once, and compose with other filters',async()=>{
 await owner.query(`INSERT INTO stock_operational.orders(id,status,seller,"createdAt")
 SELECT 'FILTER-'||lpad(n::text,2,'0'),'complete','filter-spec','2026-12-01' FROM generate_series(1,22)n;
 INSERT INTO stock_operational.order_items("orderId","productCode","quoteQuantity","deliveredQuantity","createdAt","deletedAt")
 SELECT id,'SHORT',4,2,'2026-12-01',NULL FROM stock_operational.orders WHERE id BETWEEN 'FILTER-01' AND 'FILTER-13';
 INSERT INTO stock_operational.order_items("orderId","productCode","quoteQuantity","deliveredQuantity","createdAt","deletedAt") VALUES
 ('FILTER-13','MATCHED',4,4,'2026-12-01',NULL),('FILTER-13','ALSO-SHORT',3,1,'2026-12-01',NULL),
 ('FILTER-14','MISSING',4,NULL,'2026-12-01',NULL),('FILTER-14','ANOTHER',NULL,NULL,'2026-12-01',NULL),
 ('FILTER-15','ZERO',4,0,'2026-12-01',NULL),('FILTER-16','FRACTIONAL-COUNT',4,1.5,'2026-12-01',NULL),
 ('FILTER-17','NO-QUOTE',NULL,2,'2026-12-01',NULL),('FILTER-18','FRACTIONAL-QUOTE',4.5,2,'2026-12-01',NULL),
 ('FILTER-19','EXTRA',4,6,'2026-12-01',NULL),('FILTER-20','DELETED',4,2,'2026-12-01','2026-12-02'),
 ('FILTER-22','MIXED-MISSING',4,NULL,'2026-12-01',NULL),('FILTER-22','MIXED-SHORT',4,2,'2026-12-01',NULL);
 INSERT INTO stock_operational.shipments(id,status,"createdAt") VALUES('FILTER-SHIP','draft','2026-12-01');
 INSERT INTO stock_operational.shipment_orders(id,"orderId","shipmentId","createdAt") VALUES('FILTER-LINK','FILTER-22','FILTER-SHIP','2026-12-01');`);
 const headers={Authorization:`Bearer ${process.env.STOCK_STAGING_AUTH_TOKEN}`};
 const get=async query=>{const r=await route.GET(new Request('https://example.invalid/api/orders?query=filter-spec&'+query,{headers}));assert.equal(r.status,200,await r.clone().text());return r.json();};
 const ids=page=>page.orders.map(o=>o.id);
 assert.equal((await get('page=1')).total,22);
 const short=await get('page=99&deliveryStatus=short');assert.equal(short.page,2);assert.equal(short.total,14);
 assert.deepEqual(ids(short),['FILTER-11','FILTER-12','FILTER-13','FILTER-22']);
 assert.equal(short.orders[2].productsWithoutImages.length,3,'Retain every active item on a matching order');
 const missing=await get('deliveryStatus=not-counted');assert.equal(missing.total,4);assert.deepEqual(ids(missing),['FILTER-14','FILTER-15','FILTER-16','FILTER-22']);
 const both=await get('pageSize=20&deliveryStatus=not-counted-or-short');assert.equal(both.total,17);assert.equal(both.orders.length,17);
 const linked=await get('deliveryStatus=not-counted-or-short&shipmentLink=linked&status=completed');assert.deepEqual(ids(linked),['FILTER-22']);
 assert.equal((await get('deliveryStatus=short&status=in-progress')).total,0);
});

test('Orders opt into Product Master status only for active items on the page',async()=>{
 const order='PRODUCT-LINK-TEST';
 await owner.query(`INSERT INTO stock_operational.orders(id,status,seller) VALUES ($1,'complete','Product link fixture')`,[order]);
 const active=(await owner.query(`INSERT INTO stock_operational.products("productName") VALUES ('Synthetic active product') RETURNING id`)).rows[0].id;
 const archived=(await owner.query(`INSERT INTO stock_operational.products("productName","deletedAt") VALUES ('Synthetic archived product',now()) RETURNING id`)).rows[0].id;
 const photo=(await owner.query(`INSERT INTO stock_operational.media(provider,"sourceUrl")
  VALUES ('external_url','https://example.invalid/product-link-fixture.png') RETURNING id`)).rows[0].id;
 await owner.query(`INSERT INTO stock_operational.order_items
  ("orderId","productCode","quoteQuantity","deliveredQuantity","productId","imageMediaId","deletedAt") VALUES
  ($1,'PHOTO-LINKED',4,2,$2,$4,NULL),
  ($1,'NO-PHOTO-UNLINKED',4,4,NULL,NULL,NULL),
  ($1,'NO-PHOTO-ARCHIVED-LINK',4,NULL,$3,NULL,NULL),
  ($1,'DELETED-LINK',4,2,$2,NULL,now())`,[order,active,archived,photo]);
 const headers={Authorization:`Bearer ${process.env.STOCK_STAGING_AUTH_TOKEN}`};
 const get=async suffix=>{
  const reply=await route.GET(new Request('https://example.invalid/api/orders'+suffix,{headers}));
  assert.equal(reply.status,200,await reply.clone().text());
  return reply.json();
 };
 const paged='?page=1&query=PRODUCT-LINK-TEST';
 const before=await get(paged);
 const decorated=await get(paged+'&includeProductLinkStatus=1&deliveryStatus=short');
 assert.equal(decorated.total,1);
 const row=decorated.orders[0];
 assert.deepEqual(row.productImages.map(item=>[item.productCode,item.productLinked,item.deliveredQuantity]),[['PHOTO-LINKED',true,'2']]);
 assert.deepEqual(row.productsWithoutImages.map(item=>[item.productCode,item.productLinked]).sort(),[
  ['NO-PHOTO-ARCHIVED-LINK',true],['NO-PHOTO-UNLINKED',false],
 ]);
 const withoutStatus=({productLinked,...item})=>{
  assert.equal(typeof productLinked,'boolean');
  return item;
 };
 assert.deepEqual({...row,productImages:row.productImages.map(withoutStatus),productsWithoutImages:row.productsWithoutImages.map(withoutStatus)},before.orders[0]);
 const unpaged=(await get('')).orders.find(item=>item.id===order);
 assert.equal(Object.hasOwn(unpaged.productImages[0],'productLinked'),false);
 assert.equal(Object.hasOwn(unpaged,'productsWithoutImages'),false);
});
