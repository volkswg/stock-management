/* eslint-disable @typescript-eslint/no-require-imports -- Actual pure/browser owners with synthetic ports only. */
require('../helpers/postgres-runtime.cjs');
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), { webcrypto } = require('node:crypto');
const { planReceiving, wholeQuantity, receivingId } = require('../../src/modules/inventory/domain/receiving.ts');
const { receiving } = require('../../src/modules/inventory/application/receiving.ts');
const item = (extra = {}) => ({ id: '7', revision: '5', deliveredQuantity: '8', productId: '9007199254740993', productName: 'Chair', productCode: 'C', active: true, productActive: true, received: null, ...extra });
const input = (extra = {}) => ({ mode: 'reconcile', locationId: '1', note: '', items: [{ id: '7', revision: '5', expectedReceived: '0' }], ...extra });
const locations = [{ id: '1', name: 'Warehouse', kind: 'warehouse', shopId: null }];
test('confirmed receipts post cumulative differences, never quoted quantities or duplicate totals', () => {
  assert.equal(planReceiving([item()], input(), locations)[0].delta, '8');
  const received = { productId: item().productId, locationId: '1', quantity: '8' };
  assert.deepEqual(planReceiving([item({ received })], input({ items: [{ id: '7', revision: '5', expectedReceived: '8' }] }), locations), []);
  assert.equal(planReceiving([item({ received, deliveredQuantity: '10' })], input({ items: [{ id: '7', revision: '5', expectedReceived: '8' }] }), locations)[0].delta, '2');
});
test('stale item/receipt state, unlinked/archived items, duplicates and foreign items fail closed', () => {
  for (const changed of [{ revision: '6' }, { productId: null }, { productActive: false }, { active: false }, { received: { productId: item().productId, locationId: '1', quantity: '1' } }]) assert.throws(() => planReceiving([item(changed)], input(), locations));
  assert.throws(() => planReceiving([item()], input({ items: [...input().items, ...input().items] }), locations));
  assert.throws(() => planReceiving([], input(), locations));
  assert.throws(() => planReceiving([item()], input({ locationId: '99' }), locations));
});
test('reductions need a reason; reverse uses the original product/location even after archive or relinking', () => {
  const received = { productId: '2', locationId: '1', quantity: '8' }, selected = [{ id: '7', revision: '5', expectedReceived: '8' }];
  assert.throws(() => planReceiving([item({ received })], input({ items: selected }), locations), /Reverse/);
  const reverse = input({ mode: 'reverse', locationId: null, items: selected, note: 'Wrong item' });
  assert.deepEqual(planReceiving([item({ received, productActive: false, active: false })], reverse, []), [{ itemId: '7', productId: '2', locationId: '1', previous: '8', quantity: '0', delta: '-8' }]);
  assert.throws(() => planReceiving([item({ received })], { ...reverse, note: '' }, []), /reason/);
  const same = { ...received, productId: item().productId };
  assert.throws(() => planReceiving([item({ received: same, deliveredQuantity: '6' })], input({ items: selected }), locations), /reason/);
  assert.equal(planReceiving([item({ received: same, deliveredQuantity: '6' })], input({ items: selected, note: 'Count corrected' }), locations)[0].delta, '-2');
});
test('quantities and identities retain integer precision and reject malformed/unbounded inputs', () => {
  assert.equal(receivingId('9007199254740993'), '9007199254740993');
  assert.equal(wholeQuantity('9007199254740991').toString(), '9007199254740991');
  for (const value of ['1.1', '-1', '', '01', 'NaN', '9007199254740992', null, 8]) assert.throws(() => wholeQuantity(value));
  for (const value of ['0', '9223372036854775808', '1 OR true', 1]) assert.throws(() => receivingId(value));
  for (const value of [null, {}, { ...input(), items: [] }, { ...input(), note: 'x'.repeat(1001) }, { ...input(), items: Array(201).fill(input().items[0]) }]) assert.throws(() => planReceiving([item()], value, locations));
});
test('application validates the entire snapshot before posting and performs no write for unchanged totals', async () => {
  let posts = 0, locked = false;
  const service = receiving({ review: async (id, lock) => { locked = lock; return [item()]; }, locations: async () => locations, post: async () => { posts++; return { reconciliationId: '1', changedItems: 1 }; } });
  await assert.rejects(service.reconcile('o', input({ items: [...input().items, { id: '99' }] }))); assert.equal(posts, 0);
  await service.reconcile('o', input()); assert.equal(locked, true); assert.equal(posts, 1);
});
function storage() { const entries = new Map(); return { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) }; }
function browser(fetch, sessionStorage = storage()) {
  const exports = {}, file = 'src/modules/inventory/receiving-browser.ts';
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports, Error, Map, Promise, JSON, crypto: webcrypto, sessionStorage, fetch, encodeURIComponent });
  return exports;
}
const success = () => Response.json({ result: { reconciliationId: '1', changedItems: 1 } });
test('browser double clicks share a stable key and a new intentional save gets a new key', async () => {
  const calls = []; let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  const api = browser(async (path, init) => { calls.push(init); await wait; return success(); });
  const a = api.reconcileReceiving('o', input()), b = api.reconcileReceiving('o', input()); assert.equal(a, b); assert.equal(calls.length, 1);
  await assert.rejects(api.reconcileReceiving('o', input({ note: 'Changed' })), /different/);
  assert.match(calls[0].headers['Idempotency-Key'], /^receiving:/); assert.equal(calls[0].headers['x-stock-edit-protocol'], 'row-v1');
  finish(); await a; await api.reconcileReceiving('o', input()); assert.notEqual(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
});
test('lost responses survive reload, block changed inputs and replay exactly the saved request', async () => {
  const store = storage(), calls = [];
  const first = browser(async (path, init) => { calls.push(init); throw Error('lost'); }, store);
  await assert.rejects(first.reconcileReceiving('o', input()), /not confirmed/);
  const second = browser(async (path, init) => { calls.push(init); return success(); }, store);
  await assert.rejects(second.reconcileReceiving('o', input({ locationId: '2' })), /previous/);
  await second.retryReceiving(second.receivingPath('o'));
  assert.equal(calls.length, 2); assert.equal(calls[0].body, calls[1].body); assert.equal(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']); assert.equal(second.pendingReceiving(second.receivingPath('o')), null);
});
test('unconfirmed/5xx responses retain identity; definitive rollback validation clears only a new request', async () => {
  for (const reply of [() => Response.json({}), () => Response.json({ error: 'failed' }, { status: 503 })]) {
    const api = browser(async () => reply()); await assert.rejects(api.reconcileReceiving('o', input())); assert.ok(api.pendingReceiving(api.receivingPath('o')));
  }
  const api = browser(async () => Response.json({ error: 'Changed', code: 'receiving_validation' }, { status: 409 }));
  await assert.rejects(api.reconcileReceiving('o', input()), /Changed/); assert.equal(api.pendingReceiving(api.receivingPath('o')), null);
});
test('storage failure stops before network and location/receiving pending operations have independent scopes', async () => {
  let calls = 0;
  const api = browser(async () => { calls++; return success(); }, { getItem: () => null, setItem: () => { throw Error(); } });
  await assert.rejects(api.reconcileReceiving('o', input()), /session storage/); assert.equal(calls, 0);
  const separate = browser(async path => path.endsWith('locations') ? Response.json({ location: { id: '2' } }) : success());
  await Promise.all([separate.reconcileReceiving('o', input()), separate.createReceivingLocation('Warehouse', null)]);
});
test('receiving boundary rejects server reachability in browser and effects in application', async () => {
  const { ESLint } = require('eslint'), lint = new ESLint();
  for (const [file, text] of [['src/modules/inventory/receiving-browser.ts', "import {x} from '@/infrastructure/persistence/postgres/database'; export const y=x;"], ['src/modules/inventory/application/receiving.ts', "export const x=Date.now();"]]) {
    const [result] = await lint.lintText(text, { filePath: file }); assert.ok(result.errorCount);
  }
});

const {drivePhotoPreview}=require('../../src/shared/lib/drive-photo-preview.ts');

test('Drive viewer, download, old full-size image and thumbnail URLs all display only thumbnails',()=>{
  const result={preview:'https://drive.google.com/thumbnail?id=FILE_x-1&sz=w600',driveViewer:'https://drive.google.com/file/d/FILE_x-1/view'};
  for(const source of [
    'https://drive.google.com/file/d/FILE_x-1/view',
    'https://drive.google.com/file/u/0/d/FILE_x-1/preview',
    'https://drive.google.com/open?id=FILE_x-1',
    'https://drive.google.com/uc?export=download&id=FILE_x-1',
    'https://drive.google.com/thumbnail?id=FILE_x-1&sz=w400',
    'https://drive.usercontent.google.com/download?id=FILE_x-1',
    'https://lh3.googleusercontent.com/d/FILE_x-1?authuser=0',
    'http://drive.google.com/open?id=FILE_x-1',
    '//drive.google.com/open?id=FILE_x-1',
  ])assert.deepEqual(drivePhotoPreview(source),result);
});

test('card and zoom widths preserve Drive resource keys and strip unrelated query parameters',()=>{
  for(const width of [320,400,600,900,1600]) {
    assert.deepEqual(drivePhotoPreview('https://drive.google.com/file/d/FILE_x-1/view?usp=sharing&resourcekey=0-PRIVATE',width),{
      preview:`https://drive.google.com/thumbnail?id=FILE_x-1&sz=w${width}&resourcekey=0-PRIVATE`,
      driveViewer:'https://drive.google.com/file/d/FILE_x-1/view?resourcekey=0-PRIVATE',
    });
  }
});

test('direct and local images are unchanged, including unsaved browser uploads',()=>{
  for(const source of [
    '', '/product-demo.svg', 'blob:https://app.example.test/fake-id',
    'https://images.example.test/photo.jpg?id=FILE_1',
    'https://drive.google.com.evil.test/file/d/FILE_1/view',
    'https://lh3.googleusercontent.com/other-image',
  ])assert.deepEqual(drivePhotoPreview(source),{preview:source});
});

test('unsupported Drive links are never embedded as images',()=>{
  for(const source of [
    'https://fake@drive.google.com/open?id=FILE_1',
    'https://drive.google.com:444/open?id=FILE_1',
    'https://drive.google.com/drive/folders/FILE_1','https://drive.google.com/open?id=not%2Fvalid',
    'https://drive.usercontent.google.com/non-file-path?id=FILE_1',
    'https://lh3.googleusercontent.com/d/?authuser=0',
  ])assert.deepEqual(drivePhotoPreview(source),{preview:''});
});
