/* eslint-disable @typescript-eslint/no-require-imports -- Actual route backed by owned synthetic PostgreSQL; replace only Drive. */
require('../../tests/helpers/postgres-runtime.cjs');
const test = require('node:test'), assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Client } = require('pg');
const { closePool } = require('../../src/infrastructure/persistence/postgres/database.ts');
const { configureTestLocations } = require('../movement-locations/test-setup.cjs');
const factory = require('../../src/infrastructure/files/google-drive/createGoogleDriveServiceFromConfig.ts');
const db = new URL(process.env.STOCK_DATABASE_URL);
assert.equal(db.hostname, '127.0.0.1');
db.username = 'postgres';
db.password = '';
const owner = new Client({ connectionString: db.toString() });
const active = 'WEB_MOVEMENT_ACTIVE', delivered = 'WEB_MOVEMENT_DELIVERED';
const shop = 'WEB_MOVEMENT_SHOP', inactive = 'WEB_MOVEMENT_INACTIVE';
let uploads = 0, uncertain = false;

factory.createGoogleDriveServiceFromConfig = () => ({
  async uploadImage(input) {
    uploads++;
    if (uncertain) throw new Error('Synthetic provider acknowledgement lost');
    const id = 'WEB_MOVEMENT_FILE_' + uploads;
    return { id, name: input.fileName, webViewLink: 'https://drive.google.com/file/d/' + id + '/view' };
  },
  async deleteFile() { assert.fail('No successful upload should be deleted.'); },
});
global.fetch = () => assert.fail('No live integration calls are permitted.');
const { GET, POST } = require('../../src/app/api/movements/[id]/items/route.ts');
const movementDetail = require('../../src/app/api/movements/[id]/route.ts');
const key = () => 'movement-item:' + randomUUID();
const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const context = id => ({ params: Promise.resolve({ id }) });
const request = (id, { method = 'GET', intent, destination = shop, image = jpeg, type = 'image/jpeg', authorized = true, suffix = '/items' } = {}) => {
  const headers = { 'x-stock-edit-protocol': 'row-v1' };
  if (authorized) headers.authorization = 'Bearer ' + process.env.STOCK_STAGING_AUTH_TOKEN;
  if (intent !== undefined) headers['Idempotency-Key'] = intent;
  let body;
  if (method === 'POST') {
    body = new FormData();
    body.set('shopId', destination);
    body.set('photo', new File([image], 'synthetic.jpg', { type }));
  }
  return new Request('https://example.invalid/api/movements/' + id + suffix, { headers, method, body });
};

test.before(async () => {
  await owner.connect();
  await owner.query(`INSERT INTO stock_operational.shops(id,name,active)
    VALUES ($1,'Web Movement Shop',true),($2,'Inactive Test Shop',false)`, [shop, inactive]);
  await configureTestLocations(owner);
  await owner.query(`SELECT set_config('stock.transfer_install','reviewed-home-to-shop-transfer-v1',false),
    set_config('stock.expected_isolation_id',isolation_id::text,false),
    set_config('stock.expected_revision',(SELECT value::text FROM stock_operational.revision),false)
    FROM stock_operational.environment WHERE singleton`);
  await owner.query(readFileSync('supabase/migrations/20261129153000_home_to_shop_stock_transfers.sql', 'utf8'));
  await owner.query(`INSERT INTO stock_operational.movements(id,"userId",status,"totalQuantity")
    VALUES ($1,'SYNTHETIC_LINE_USER','in_progress',0),($2,'SYNTHETIC_LINE_USER','delivered',0)`, [active, delivered]);
});
test.after(async () => { await closePool(); await owner.end(); });

test('web item route cannot create a master or upload without permission, a key, an open master, a mapped shop and a valid photo', async () => {
  assert.equal((await GET(request(active, { authorized: false }), context(active))).status, 401);
  const optionsResponse = await GET(request(active), context(active));
  assert.equal(optionsResponse.status, 200);
  const options = await optionsResponse.json();
  assert.ok(options.sourceName);
  assert.ok(options.shops.some(row => row.id === shop));
  assert.ok(!options.shops.some(row => row.id === inactive));
  for (const [master, args, status] of [
    [active, { authorized: false, intent: key() }, 401],
    [active, {}, 428],
    [active, { intent: 'bad-identity' }, 428],
    [active, { intent: key(), destination: inactive }, 409],
    [active, { intent: key(), destination: 'NO_SUCH_SHOP' }, 409],
    [active, { intent: key(), image: Buffer.from('not a photo') }, 415],
    [active, { intent: key(), image: Buffer.alloc(4_000_001) }, 413],
    [active, { intent: key(), type: 'image/svg+xml' }, 400],
    [delivered, { intent: key() }, 409],
    ['NO_SUCH_MASTER', { intent: key() }, 404],
  ]) {
    const response = await POST(request(master, { method: 'POST', ...args }), context(master));
    assert.equal(response.status, status, await response.text());
  }
  assert.equal(uploads, 0);
  assert.equal((await owner.query("SELECT id FROM stock_operational.movements WHERE id='NO_SUCH_MASTER'")).rowCount, 0);
});

test('one browser upload adds one photo-only item on an empty LINE movement; retries and changed input do not re-upload', async () => {
  const masterBefore = (await owner.query('SELECT * FROM stock_operational.movements WHERE id=$1', [active])).rows[0];
  const intent = key();
  const create = () => POST(request(active, { method: 'POST', intent }), context(active));
  const [first, second] = await Promise.all([create(), create()]);
  assert.equal(first.status, 201, await first.clone().text());
  assert.equal(second.status, 201, await second.clone().text());
  const result = await first.json();
  assert.deepEqual(await second.json(), result);
  assert.equal(result.itemId, 'MOVED-' + intent.split(':')[1]);
  assert.equal(uploads, 1);
  const changed = await POST(request(active, { method: 'POST', intent, image: Buffer.concat([jpeg, Buffer.from([1])]) }), context(active));
  assert.equal(changed.status, 409);
  assert.equal(uploads, 1);
  const row = (await owner.query(`SELECT d.*,m."createdBy",m."sizeBytes",source.type AS source,to_loc."shopId" AS destination
    FROM stock_operational.movement_details d JOIN stock_operational.media m ON m.id=d."productImageMediaId"
    JOIN stock_operational.stock_locations source ON source.id=d."fromLocationId"
    JOIN stock_operational.stock_locations to_loc ON to_loc.id=d."toLocationId"
    WHERE d."movementMasterId"=$1`, [active])).rows;
  assert.equal(row.length, 1);
  assert.equal(row[0].id, result.itemId);
  assert.equal(row[0].createdBy, 'web');
  assert.equal(Number(row[0].sizeBytes), jpeg.length);
  assert.equal(row[0].source, 'warehouse');
  assert.equal(row[0].destination, shop);
  assert.equal(row[0].shopId, shop);
  assert.equal(row[0].quantity, null);
  assert.equal(row[0].productId, null);
  assert.deepEqual((await owner.query('SELECT * FROM stock_operational.movements WHERE id=$1', [active])).rows[0], masterBefore);
  const detail = await movementDetail.GET(request(active, { suffix: '' }), context(active));
  assert.equal(detail.status, 200, await detail.clone().text());
  const detailBody = await detail.json();
  assert.deepEqual(detailBody.records.map(record => record.movementId), [result.itemId]);
  assert.equal(detailBody.packing[result.itemId], null);
  assert.equal((await owner.query('SELECT 1 FROM stock_operational.stock_transfer_postings WHERE "movementItemId"=$1', [result.itemId])).rowCount, 0);
});

test('a lost Drive acknowledgement is not blindly uploaded again under the same key', async () => {
  uncertain = true;
  try {
    const intent = key(), before = uploads;
    const run = () => POST(request(active, { method: 'POST', intent }), context(active));
    assert.equal((await run()).status, 503);
    const retry = await run();
    assert.equal(retry.status, 503);
    assert.match((await retry.json()).error, /reconciliation/);
    assert.equal(uploads, before + 1);
    assert.equal((await owner.query('SELECT id FROM stock_operational.movement_details WHERE id=$1', ['MOVED-' + intent.split(':')[1]])).rowCount, 0);
  } finally { uncertain = false; }
});
