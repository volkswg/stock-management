/* eslint-disable @typescript-eslint/no-require-imports -- Current HTTP/application owners on a fresh synthetic localhost database only. */
require('../../tests/helpers/postgres-runtime.cjs');
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), crypto = require('node:crypto'), { Client } = require('pg');
const endpoint = new URL(process.env.STOCK_DATABASE_URL); assert.equal(endpoint.hostname, '127.0.0.1'); endpoint.username = 'postgres'; endpoint.password = '';
const owner = new Client({ connectionString: endpoint.toString() });
const originalQuery = Client.prototype.query;
Client.prototype.query = function (...args) {
  const result = originalQuery.apply(this, args);
  return result?.then ? result.catch(error => { console.error('Synthetic receiving SQL diagnostic', error.code, error.message); throw error; }) : result;
};
const { transaction, closePool } = require('../../src/infrastructure/persistence/postgres/database.ts');
const { createReceiving } = require('../../src/modules/inventory/receiving-server.ts');
const route = require('../../src/app/api/orders/[id]/receiving/route.ts'), locationRoute = require('../../src/app/api/stock/locations/route.ts'), stockRoute = require('../../src/app/api/products/[id]/stock/route.ts');
global.fetch = () => { throw Error('External providers forbidden in receiving acceptance'); };
const auth = { Authorization: 'Bearer ' + process.env.STOCK_STAGING_AUTH_TOKEN, 'x-stock-edit-protocol': 'row-v1', 'Content-Type': 'application/json' };
const context = (id = 'RECEIVING-ORDER') => ({ params: Promise.resolve({ id }) });
const request = (path, method = 'GET', body, key = 'receiving:' + crypto.randomUUID()) => new Request('https://synthetic.invalid' + path, { method, headers: { ...auth, ...(key ? { 'Idempotency-Key': key } : {}) }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });
const review = async (id = 'RECEIVING-ORDER') => { const r = await route.GET(request('/api/orders/' + id + '/receiving'), context(id)); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
const post = (body, key, id = 'RECEIVING-ORDER') => route.POST(request('/api/orders/' + id + '/receiving', 'POST', body, key), context(id));
let location, product, ids, settings, baseline;
const entry = async (id = ids[0], extra = {}) => { const data = await review(), item = data.items.find(i => i.id === id); return { mode: 'reconcile', locationId: location.id, note: '', items: [{ id, revision: item.revision, expectedReceived: item.received?.quantity ?? '0' }], ...extra }; };
const stock = async () => { const r = await stockRoute.GET(request('/api/products/' + product + '/stock'), context(product)); assert.equal(r.status, 200, await r.clone().text()); return r.json(); };
const count = async () => (await owner.query('SELECT count(*)::int n FROM stock_operational.order_stock_entries')).rows[0].n;
test.before(async () => {
  await owner.connect(); const identity = (await owner.query('SELECT isolation_id::text,purpose FROM stock_operational.environment')).rows[0];
  assert.equal(identity.purpose, 'isolated-staging'); assert.notEqual(identity.isolation_id, '349b9289-f684-4ec5-ac22-924b2be1946b');
  settings = `SELECT set_config('stock.receiving_install','reviewed-order-receiving-v1',false),set_config('stock.expected_isolation_id','${identity.isolation_id}',false); SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision;`;
  const install = fs.readFileSync('supabase/migrations/20261129123325_order_receiving_stock_after_location_type.sql', 'utf8');
  await assert.rejects(owner.query(install)); await owner.query('ROLLBACK');
  await assert.rejects(owner.query(settings.replace(identity.isolation_id, crypto.randomUUID()) + install)); await owner.query('ROLLBACK');
  await owner.query("UPDATE stock_operational.environment SET purpose='production'");
  await assert.rejects(owner.query(settings + install)); await owner.query('ROLLBACK');
  await owner.query("UPDATE stock_operational.environment SET purpose='isolated-staging'");
  // A stale layout must fail before creating either ledger table.
  await owner.query('ALTER TABLE stock_operational.stock_locations RENAME COLUMN type TO kind');
  await assert.rejects(owner.query(settings + install)); await owner.query('ROLLBACK');
  assert.equal((await owner.query("SELECT to_regclass('stock_operational.order_stock_reconciliations') IS NULL AS absent")).rows[0].absent, true);
  await owner.query('ALTER TABLE stock_operational.stock_locations RENAME COLUMN kind TO type');
  await owner.query(`INSERT INTO stock_operational.stock_locations(name,type) VALUES('Foundation Home','warehouse');INSERT INTO stock_operational.movement_location_settings(singleton,"defaultSourceLocationId") SELECT true,id FROM stock_operational.stock_locations WHERE name='Foundation Home';`);
  const shared=async()=>({locations:(await owner.query('SELECT to_jsonb(t) j FROM stock_operational.stock_locations t ORDER BY id')).rows,settings:(await owner.query('SELECT * FROM stock_operational.movement_location_settings')).rows,sequence:(await owner.query('SELECT last_value,is_called FROM stock_operational.stock_locations_id_seq')).rows});
  const sharedBefore=await shared();
  baseline = (await owner.query('SELECT value::text FROM stock_operational.revision')).rows;
  await owner.query(settings + install); assert.deepEqual((await owner.query('SELECT value::text FROM stock_operational.revision')).rows, baseline);
  await owner.query(`SELECT set_config('stock.receiving_rollback','reviewed-empty-receiving-rollback-v1',false)`);
  await owner.query(fs.readFileSync('tools/order-receiving/rollback-empty.sql', 'utf8')); assert.deepEqual(await shared(),sharedBefore); await owner.query(settings + install); assert.deepEqual(await shared(),sharedBefore);
  await owner.query(`INSERT INTO stock_operational.orders(id,status,seller,remark) VALUES('RECEIVING-ORDER','complete','Synthetic supplier','Keep order'),('OTHER-RECEIVING','complete','Synthetic','Other');`);
  product = (await owner.query(`INSERT INTO stock_operational.products("productName","productCode",variant) VALUES('Receiving chair','RECEIVE','Blue') RETURNING id::text`)).rows[0].id;
  ids = (await owner.query(`INSERT INTO stock_operational.order_items("orderId","productCode","quoteQuantity","deliveredQuantity","productId") VALUES('RECEIVING-ORDER','HISTORICAL',10,8,$1),('RECEIVING-ORDER','OTHER',5,3,$1),('RECEIVING-ORDER','UNLINKED',4,2,NULL),('OTHER-RECEIVING','FOREIGN',1,1,$1) RETURNING id::text`, [product])).rows.map(r => r.id);
});
test.after(async () => { await closePool(); await owner.end(); });
test('staging auth, idempotency and validation reject before any receipt or location writes', async () => {
  assert.equal((await route.POST(new Request('https://synthetic.invalid/api/orders/RECEIVING-ORDER/receiving', { method: 'POST' }), context())).status, 401);
  assert.equal((await post({}, '')).status, 428); assert.equal(await count(), 0);
  const r = await locationRoute.POST(request('/api/stock/locations', 'POST', { name: 'Main warehouse', shopId: null })); assert.equal(r.status, 200, await r.clone().text()); location = (await r.json()).location; assert.equal(location.kind, 'warehouse');
  assert.equal((await post({})).status, 400); assert.equal((await post(await entry(ids[2]))).status, 409); assert.equal((await post(await entry(ids[0], { items: [{ id: ids[3], revision: '0', expectedReceived: '0' }] }))).status, 409); assert.equal(await count(), 0);
  assert.equal((await stock()).balances.length, 0);
});
test('concurrent same-key retries commit one receipt and preserve historical order item fields/revisions', async () => {
  const before = (await owner.query('SELECT to_jsonb(t) j FROM stock_operational.order_items t WHERE id=$1', [ids[0]])).rows;
  const body = await entry(), key = 'receiving:' + crypto.randomUUID(), replies = await Promise.all([post(body, key), post(body, key)]);
  assert.ok(replies.every(r => r.status === 200), await replies[0].clone().text()); assert.deepEqual(await replies[0].json(), await replies[1].json()); assert.equal(await count(), 1);
  assert.deepEqual((await owner.query('SELECT to_jsonb(t) j FROM stock_operational.order_items t WHERE id=$1', [ids[0]])).rows, before);
  assert.equal((await stock()).balances[0].quantity, '8'); assert.equal((await post({ ...body, note: 'Changed' }, key)).status, 409);
  assert.equal((await post(await entry())).status, 200); assert.equal(await count(), 1);
  const stale = await entry(); await owner.query('UPDATE stock_operational.order_items SET "deliveredQuantity"=9 WHERE id=$1', [ids[0]]);
  assert.equal((await post(stale)).status, 409); assert.equal(await count(), 1);
});
test('later cumulative total posts only the difference; unrelated item edits do not block', async () => {
  await owner.query('UPDATE stock_operational.order_items SET "deliveredQuantity"=10 WHERE id=$1', [ids[0]]);
  const body = await entry(); await owner.query('UPDATE stock_operational.order_items SET "productCode"=\'Edited other\' WHERE id=$1', [ids[1]]);
  assert.equal((await post(body)).status, 200); const result = await stock(); assert.equal(result.balances[0].quantity, '10'); assert.equal(result.history[0].delta, '2'); assert.equal(result.history[1].delta, '8');
});
test('fresh keys from stale snapshots cannot double receive and all-or-nothing selection rejects stale children', async () => {
  const body = await entry(ids[1]), replies = await Promise.all([post(body), post(body)]); assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  const input = await entry(), other = (await review()).items.find(i => i.id === ids[1]); input.items.push({ id: ids[1], revision: other.revision, expectedReceived: '0' });
  const n = await count(); assert.equal((await post(input)).status, 409); assert.equal(await count(), n); assert.equal((await stock()).balances[0].quantity, '13');
});
test('reductions and reversals need reasons; corrections retain append-only original history', async () => {
  await owner.query('UPDATE stock_operational.order_items SET "deliveredQuantity"=6.000 WHERE id=$1', [ids[0]]);
  const body = await entry(); assert.equal((await post(body)).status, 400); assert.equal((await post({ ...body, note: 'Count corrected' })).status, 200);
  assert.equal((await stock()).balances[0].quantity, '9');
  const reverse = await entry(ids[0], { mode: 'reverse', locationId: null, note: 'Receipt reversed for review' }); assert.equal((await post(reverse)).status, 200);
  const result = await stock(); assert.equal(result.balances[0].quantity, '3'); assert.equal(result.history[0].delta, '-6'); assert.equal(result.history.at(-1).delta, '8');
});
test('archived products reject new receiving but original receipts can still be reversed', async () => {
  await owner.query('UPDATE stock_operational.products SET "deletedAt"=now() WHERE id=$1', [product]);
  assert.equal((await post(await entry())).status, 409);
  assert.equal((await post(await entry(ids[1], { mode: 'reverse', locationId: null, note: 'Archived receipt corrected' }))).status, 200); assert.equal((await stock()).balances[0].quantity, '0');
  // Archived catalogue rows cannot be resurrected by the existing guard. Start
  // the next independent receipt with a new, explicitly linked active product.
  product = (await owner.query(`INSERT INTO stock_operational.products("productName","productCode") VALUES('Replacement receiving chair','RECEIVE-NEW') RETURNING id::text`)).rows[0].id;
  await owner.query('UPDATE stock_operational.order_items SET "productId"=$2 WHERE id=$1', [ids[0], product]);
});
test('unknown COMMIT acknowledgement replays the journal without a second stock increase', async () => {
  const body = await entry(), key = 'receiving:' + crypto.randomUUID(), original = Client.prototype.query; let lose = true;
  Client.prototype.query = function (...args) { const result = original.apply(this, args); return result?.then ? result.then(value => { if (args[0] === 'COMMIT' && lose) { lose = false; throw Error('Synthetic lost COMMIT acknowledgement'); } return value; }) : result; };
  try { assert.equal((await post(body, key)).status, 503); } finally { Client.prototype.query = original; }
  const n = await count(); assert.equal((await post(body, key)).status, 200); assert.equal(await count(), n); assert.equal((await stock()).balances[0].quantity, '6');
});
test('locations use Shop Master IDs; history is bounded and schemas retain private append-only grants', async () => {
  await owner.query(`INSERT INTO stock_operational.shops(id,name,active) VALUES('RECEIVING-SHOP','Synthetic shop',true)`);
  const r = await locationRoute.POST(request('/api/stock/locations', 'POST', { name: 'Shop stock', shopId: 'RECEIVING-SHOP' })); assert.equal(r.status, 200); const shopLocation = (await r.json()).location; assert.equal(shopLocation.shopId, 'RECEIVING-SHOP'); assert.equal(shopLocation.kind, 'shop');
  assert.equal((await locationRoute.POST(request('/api/stock/locations', 'POST', { name: 'Other', shopId: 'RECEIVING-SHOP' }))).status, 409);
  await owner.query('UPDATE stock_operational.order_items SET "productId"=$2 WHERE id=$1', [ids[1], product]);
  assert.equal((await post(await entry(ids[1], { locationId: shopLocation.id }))).status, 200);
  assert.deepEqual((await stock()).balances.map(b => [b.locationName, b.quantity]), [['Main warehouse', '6'], ['Shop stock', '3']]);
  const privileges = (await owner.query(`SELECT has_table_privilege('anon','stock_operational.order_stock_entries','SELECT') a,has_table_privilege('authenticated','stock_operational.order_stock_entries','SELECT') u,has_table_privilege('stock_runtime','stock_operational.order_stock_entries','UPDATE') w,has_table_privilege('stock_runtime','stock_operational.order_stock_entries','DELETE') d`)).rows[0]; assert.deepEqual(privileges, { a: false, u: false, w: false, d: false });
  await assert.rejects(owner.query(fs.readFileSync('tools/order-receiving/rollback-empty.sql', 'utf8'))); await owner.query('ROLLBACK');
  const result = await transaction(false, () => createReceiving().stock(product)); const next = await transaction(false, () => createReceiving().stock(product, result.history[0].id)); assert.ok(next.history.every(row => BigInt(row.id) < BigInt(result.history[0].id)));
});
test('canceled-order whitespace matches existing normalization; only original-stock reversal remains available', async () => {
  await owner.query('UPDATE stock_operational.orders SET status=$1 WHERE id=$2', ['\u00a0canceled\t', 'RECEIVING-ORDER']);
  assert.equal((await post(await entry())).status, 409);
  assert.equal((await post(await entry(ids[0], { mode: 'reverse', locationId: null, note: 'Canceled order receipt reversed' }))).status, 200);
  assert.equal((await stockRoute.GET(request('/api/products/999999/stock'), context('999999'))).status, 404);
  assert.equal((await stockRoute.GET(new Request('https://synthetic.invalid/api/products/' + product + '/stock'), context(product))).status, 401);
  assert.equal((await locationRoute.GET(new Request('https://synthetic.invalid/api/stock/locations'))).status, 401);
});

test('mobile delivery counts edit only the selected order item, even when it has no photo',async()=>{
 const orderId='MOBILE-DELIVERY-TEST';
 await owner.query("INSERT INTO stock_operational.orders(id,status,seller) VALUES($1,'draft','Synthetic mobile test')",[orderId]);
 const [itemId,otherId]=(await owner.query(
  `INSERT INTO stock_operational.order_items("orderId","productCode","quoteQuantity") VALUES($1,'NO-PHOTO',6),($1,'SIBLING',2) RETURNING id::text`,[orderId]
 )).rows.map(r=>r.id);
 const list=require('../../src/app/api/orders/route.ts');
 const patch=require('../../src/app/api/orders/[id]/items/[itemId]/route.ts').PATCH;
 const load=async()=>{
  const response=await list.GET(request('/api/orders?query='+orderId+'&page=1&pageSize=10'));
  assert.equal(response.status,200,await response.clone().text());return response.json();
 };
 const initial=await load(), order=initial.orders[0],item=order.productsWithoutImages.find(i=>i.id===itemId);
 assert.deepEqual(order.productImages,[]);assert.equal(item.imageUrl,'');assert.equal(item.deliveredQuantity,'');
 const scope='/api/orders/'+orderId+'/items/'+itemId;
 const token=initial.stockEditRows.find(row=>row.scope===scope)?.token;assert.ok(token);
 const submit=(key,expected,quantity)=>patch(new Request('https://synthetic.invalid'+scope,{
  method:'PATCH',headers:{...auth,'Idempotency-Key':key,'If-Match':expected,'x-stock-edit-scope':scope},
  body:JSON.stringify({quantityType:'delivered',quantity}),
 }),{params:Promise.resolve({id:orderId,itemId})});
 const key=crypto.randomUUID(),stockEntriesBefore=await count();
 const save=await submit(key,token,3);assert.equal(save.status,200,await save.clone().text());
 const acknowledged=await save.json();assert.equal(acknowledged.item.quantity,'3');
 assert.deepEqual(await(await submit(key,token,3)).json(),acknowledged);
 assert.equal((await submit(crypto.randomUUID(),token,5)).status,409);
 const refreshed=await load(),current=refreshed.orders[0].productsWithoutImages;
 assert.equal(current.find(i=>i.id===itemId).deliveredQuantity,'3');
 assert.equal(current.find(i=>i.id===itemId).quoteQuantity,'6');
 assert.equal(current.find(i=>i.id===otherId).deliveredQuantity,'');
 assert.notEqual(refreshed.stockEditRows.find(row=>row.scope===scope)?.token,token);
 const legacy=await (await list.GET(request('/api/orders'))).json();
 assert.equal(legacy.orders.find(o=>o.id===orderId).productsWithoutImages,undefined);
 assert.deepEqual(legacy.orders.find(o=>o.id===orderId).productImages,[]);
 assert.equal(await count(),stockEntriesBefore);
});
