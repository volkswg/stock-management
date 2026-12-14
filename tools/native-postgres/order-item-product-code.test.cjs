/* eslint-disable @typescript-eslint/no-require-imports -- Load the actual TypeScript routes in the synthetic PostgreSQL harness. */
require('../../tests/helpers/postgres-runtime.cjs');
const assert = require('node:assert/strict');
const {createHash, randomUUID} = require('node:crypto');
const test = require('node:test');
const {Client} = require('pg');
const {closePool} = require('../../src/infrastructure/persistence/postgres/database.ts');
const detail = require('../../src/app/api/orders/[id]/route.ts');
const bulk = require('../../src/app/api/orders/[id]/items/route.ts');
const single = require('../../src/app/api/orders/[id]/items/[itemId]/route.ts');
global.fetch = () => { throw new Error('Live providers are forbidden in this test'); };

const url = new URL(process.env.STOCK_DATABASE_URL);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/np_blank_product_code');
url.username = 'postgres';
url.password = '';
const owner = new Client({connectionString: url.toString()});
const id = 'ORDER-CLEAR-CODE';
const path = '/api/orders/' + id;
const bulkPath = path + '/items';
const headers = {Authorization: 'Bearer ' + process.env.STOCK_STAGING_AUTH_TOKEN, 'x-stock-edit-protocol': 'row-v1'};
const ctx = {params: Promise.resolve({id})};
let itemId, siblingId;

test.before(async () => {
  await owner.connect();
  await owner.query('INSERT INTO stock_operational.orders(id,status) VALUES ($1,$2)', [id, 'draft']);
  const {rows: [media]} = await owner.query('INSERT INTO stock_operational.media(provider,"sourceUrl") VALUES ($1,$2) RETURNING id', ['external_url', 'https://example.invalid/product.jpg']);
  const {rows} = await owner.query('INSERT INTO stock_operational.order_items("orderId","productCode","quoteQuantity","deliveredQuantity","imageMediaId") VALUES ($1,$2,5,3,$3),($1,NULL,2,1,$3) RETURNING id::text', [id, 'ORIGINAL-CODE', media.id]);
  [itemId, siblingId] = rows.map(row => row.id);
});
test.after(async () => { await closePool(); await owner.end(); });

async function readOrder() {
  const response = await detail.GET(new Request('https://example.invalid' + path, {headers}), ctx);
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
async function patch(item, fields, grouped) {
  const itemPath = bulkPath + '/' + item;
  const {stockEditRows} = await readOrder();
  const row = stockEditRows.find(entry => entry.scope === itemPath);
  assert.ok(row);
  const scope = grouped ? bulkPath : itemPath;
  const batch = createHash('sha256').update(JSON.stringify([[row.scope, row.token]])).digest('hex');
  const request = new Request('https://example.invalid' + scope, {
    method: 'PATCH',
    headers: {
      ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(),
      'x-stock-edit-scope': scope, 'If-Match': grouped ? '"stock-batch-v1-' + batch + '"' : row.token,
    },
    body: JSON.stringify(grouped ? {items: [{id: item, ...fields}]} : fields),
  });
  const response = grouped ? await bulk.PATCH(request, ctx) : await single.PATCH(request, {params: Promise.resolve({id, itemId: item})});
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
async function stored(item) {
  return (await owner.query('SELECT "productCode", "quoteQuantity", "deliveredQuantity" FROM stock_operational.order_items WHERE id=$1', [item])).rows[0];
}

test('Order Detail stores a cleared product code as SQL NULL and displays it as blank', async () => {
  const {items} = await patch(itemId, {productCode: ''}, true);
  assert.equal(items[0].productCode, '');
  assert.deepEqual(await stored(itemId), {productCode: null, quoteQuantity: '5', deliveredQuantity: '3'});
  const {order} = await readOrder();
  const saved = order.productImages.find(item => item.id === itemId);
  assert.equal(saved.productCode, '');
});

test('single-item edits accept a code and clear whitespace without changing quantities', async () => {
  assert.equal((await patch(itemId, {productCode: ' NEXT '}, false)).item.productCode, 'NEXT');
  assert.equal((await stored(itemId)).productCode, 'NEXT');
  assert.equal((await patch(itemId, {productCode: '  '}, false)).item.productCode, '');
  assert.deepEqual(await stored(itemId), {productCode: null, quoteQuantity: '5', deliveredQuantity: '3'});
});

test('quantity-only edits preserve a pre-existing SQL NULL product code', async () => {
  await patch(siblingId, {quantityType: 'quote', quantity: 4}, false);
  assert.deepEqual(await stored(siblingId), {productCode: null, quoteQuantity: '4', deliveredQuantity: '1'});
});
