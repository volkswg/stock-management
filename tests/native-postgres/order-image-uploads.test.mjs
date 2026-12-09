import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto, createHash } from 'node:crypto';
import ts from 'typescript';
import namingHistory from '../helpers/sales-naming-history.cjs';
import receivingHistory from '../helpers/receiving-history.cjs';
import { dirname, resolve } from 'node:path';
const plain = value => JSON.parse(JSON.stringify(value));
async function waitFor(predicate) { for (let n = 0; n < 250; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 2)); } assert.ok(predicate(), "Expected async operation did not start"); }
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

function load(file, { imports = {}, globals = {}, source = readFileSync(file, 'utf8') } = {}) {
  const exports = {};
  const code = ts.transpileModule(source, { fileName: file.replace(/\.mjs$/, '.ts'), compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  new vm.Script(code).runInNewContext({ exports, Error, Map, Set, Promise, Date, setTimeout,
    File, FormData, Response, AbortController, TextEncoder, Uint8Array, crypto: webcrypto,
    ...globals, require(name) { assert.ok(Object.hasOwn(imports, name), `Unexpected dependency ${name}`); return imports[name]; },
  });
  return exports;
}
// Reuse the existing component harness body with a closed CURRENT-source
// loader. Its default historical loader intentionally cannot load this release.
const { componentHarness, elements } = load('tests/helpers/component-harness.mjs', {
  source: readFileSync('tests/helpers/component-harness.mjs', 'utf8').replace(/^import .*;\n/gm, ''),
  globals: { readFileSync, dirname, resolve, ts, canonicalPath: path => path, loadSource: load },
});
function storage() {
  const data = new Map();
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
}
const image = (text = 'synthetic', size) => new File([size ? new Uint8Array(size) : text], text + '.jpeg', { type: 'image/jpeg' });
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function browser(post, store = storage(), postgres = true, source) {
  const posts = [];
  const api = load('src/modules/orders/ui/api.ts', { ...(source === undefined ? {} : { source }), globals: { sessionStorage: store, fetch: async (url, init) => {
    if (init.method === 'HEAD') assert.equal(url, '/api/orders');
    else assert.match(url, /^\/api\/orders\/(?:with-images|[^/]+\/images)$/);
    if (init.method === 'HEAD') return new Response(null, { headers: postgres ? { 'x-stock-revision': '"stock-v2-23"' } : {} });
    posts.push(init); return post(init, posts.length, url);
  } } });
  return { ...api, posts, store };
}
const receipt = (init, n = 1) => ({ id: uuid(n), url: `https://example.invalid/image/${n}`, imageType: init.body.get('imageType'), uploadKey: init.headers['Idempotency-Key'] });
const saved = () => Response.json({ order: { id: 'SYNTHETIC_ORDER' } }, { status: 201 });
const pendingOrderKey = 'stock-orders-pending-creation:v1';
const refs = () => ['bill', 'product'].map((imageType, i) => ({ id: uuid(i + 1), url: `https://example.invalid/${i}`, imageType, uploadKey: 'order-image:' + uuid(i + 1) }));

test('current browser exposes only reference-based order creation and sends JSON', async () => {
  const b = browser(init => { assert.equal(typeof init.body, 'string'); assert.equal(init.headers['Content-Type'], 'application/json'); return saved(); });
  assert.equal(b.createOrder, undefined);
  const source = ts.createSourceFile('api.ts', readFileSync('src/modules/orders/ui/api.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  assert.equal(source.statements.some(statement => ts.isTypeAliasDeclaration(statement) && statement.name.text === 'CreateOrderInput'), false);
  await b.createOrderFromUploadedImages({ seller: 'Synthetic', images: refs() });
  assert.equal(b.posts.length, 1); assert.deepEqual(JSON.parse(b.posts[0].body).images, refs());
});

test('a pending JSON order from the previous browser survives reload with its exact body and key', async () => {
  const store = storage(), input = { seller: 'Synthetic', images: refs() };
  const previous = browser(() => { throw Error('Previous response lost'); }, store, true, namingHistory.beforeSalesNaming('src/modules/orders/ui/api.ts').toString());
  await assert.rejects(previous.createOrderFromUploadedImages(input), /previous order/);
  const current = browser(saved, store);
  await current.createOrderFromUploadedImages(input);
  assert.equal(current.posts[0].body, previous.posts[0].body);
  assert.equal(current.posts[0].headers['Idempotency-Key'], previous.posts[0].headers['Idempotency-Key']);
  assert.equal(store.getItem(pendingOrderKey), null);
});

test('the older global pending namespace still blocks a replacement operation without resetting identity', async () => {
  const b = browser(() => { throw Error('Synthetic lost response'); });
  const input = { images: refs() }; await assert.rejects(b.createOrderFromUploadedImages(input));
  const pending = JSON.parse(b.store.getItem(pendingOrderKey));
  // Synthetic old-browser state only. Never clear a real pending operation.
  b.store.removeItem(pendingOrderKey); b.store.setItem(`stock-pending-operation:${pending.fingerprint}`, pending.key);
  const next = browser(() => assert.fail('Older pending operation was bypassed'), b.store);
  await assert.rejects(next.createOrderFromUploadedImages(input), error => error.message.includes(pending.key));
  assert.equal(next.posts.length, 0); assert.equal(b.store.getItem(`stock-pending-operation:${pending.fingerprint}`), pending.key);
  assert.equal(b.store.getItem(pendingOrderKey), null);
});

test('server multipart support and shared retry/fingerprint/upload function bodies remain unchanged', () => {
  const file = 'src/app/api/orders/with-images/route.ts';
  const witness = JSON.parse(readFileSync('tests/fixtures/receipt-payment-retirement-before.json', 'utf8'));
  const original = receivingHistory.beforeReceiving(file, readFileSync(file));
  assert.equal(createHash('sha256').update(original).digest('hex'), witness.files[file]);
  const exceptReferenceCreation = text => {
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const body = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createFromReferences')?.body;
    assert.ok(body);
    return text.slice(0, body.getStart(tree)) + text.slice(body.getEnd());
  };
  assert.equal(exceptReferenceCreation(readFileSync(file, 'utf8')), exceptReferenceCreation(original.toString()));
  const api = 'src/modules/orders/ui/api.ts';
  const before = ts.createSourceFile(api, namingHistory.beforeSalesNaming(api).toString(), ts.ScriptTarget.Latest, true);
  const after = ts.createSourceFile(api, readFileSync(api, 'utf8'), ts.ScriptTarget.Latest, true);
  for (const name of ['fingerprintOrderCreation', 'orderCreationRevision', 'submitOrderCreation', 'readPendingOrder', 'savePendingOrder', 'getPendingOrderCreationNotice', 'readImageUpload']) {
    const body = tree => tree.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name)?.body?.getText(tree);
    assert.equal(typeof body(before), 'string', name); assert.equal(body(after), body(before), name);
  }
});

test('the JSON route accepts more than 10 references of each type without changing legacy multipart limits', async () => {
  const writes = [];
  const forbidden = () => assert.fail('Reference creation must not upload bytes again');
  const { POST } = load('src/app/api/orders/with-images/route.ts', { imports: {
    '@/composition/staging-upload-cleanup': { withStagingUploadCleanup: forbidden },
    '@/composition/postgres/route': { withPersistence: handler => handler },
    'next/server': { NextResponse: { json: Response.json } },
    '@/config': { getConfig: forbidden },
    '@/infrastructure/files/google-drive': { createGoogleDriveServiceFromConfig: forbidden },
    '@/composition/postgres/service': { createBusinessDatabase: () => ({}) },
    '@/modules/orders/server': {
      createOrderWithImages: forbidden, uploadOrderCreationImage: forbidden,
      createOrderFromUploadedImages: async input => { writes.push(plain(input.images)); return { id: 'SYNTHETIC_ORDER' }; },
    },
  } });
  const images = Array.from({ length: 25 }, (_, i) => ({
    id: uuid(i + 1), url: `https://example.invalid/${i}`, imageType: i < 12 ? 'bill' : 'product', uploadKey: 'order-image:' + uuid(i + 1),
  }));
  const send = (body, headers) => POST(new Request('https://example.invalid/api/orders/with-images', { method: 'POST', headers, body }));
  const json = images => send(JSON.stringify({ images }), { 'Content-Type': 'application/json' });
  assert.equal((await json(images)).status, 201);
  assert.deepEqual(writes, [images]);
  for (const bad of [images.filter(image => image.imageType === 'product'), [...images, { ...images[0], id: 'bad' }]]) {
    assert.equal((await json(bad)).status, 400);
  }
  const legacy = new FormData();
  legacy.append('billImages', image('bill'));
  for (let i = 0; i < 11; i++) legacy.append('productImages', image(`legacy-${i}`));
  assert.equal((await send(legacy)).status, 400);
  assert.equal(writes.length, 1);
});

test('row protocol keeps uncertain order creation retryable without pinning the Orders collection',async()=>{
 const store=storage(),posts=[];let lose=true,globalRevision=1;
 const api=()=>load('src/modules/orders/ui/api.ts',{globals:{sessionStorage:store,fetch:async(url,init)=>{
  if(init.method==='HEAD')return new Response(null,{headers:{'x-stock-edit-protocol':'row-v1','x-stock-revision':`"stock-v2-${globalRevision}"`}});
  posts.push(init);if(lose)throw Error('response lost');return saved();
 }}});
 await assert.rejects(api().createOrderFromUploadedImages({seller:'Synthetic',images:refs()}),/unconfirmed|same|saved|confirmation/i);
 lose=false;globalRevision=99;await api().createOrderFromUploadedImages({seller:'Synthetic',images:refs()});
 assert.equal(posts.length,2);assert.equal(posts[0].headers['Idempotency-Key'],posts[1].headers['Idempotency-Key']);
 assert.equal(posts[0].headers['If-Match'],undefined);assert.equal(posts[1].headers['If-Match'],undefined);
});

test('each selection uploads separately even when their combined bytes exceed the platform limit; creation sends JSON references only', async () => {
  const b = browser((init, n) => typeof init.body === 'string' ? saved() : Response.json({ image: receipt(init, n) }, { status: 201 }));
  const bill = await b.uploadOrderCreationImage(image('bill', 3_000_000), 'bill');
  assert.equal(b.posts.length, 1); // Upload before the user submits the order.
  const product = await b.uploadOrderCreationImage(image('product', 3_000_000), 'product');
  await b.createOrderFromUploadedImages({ seller: 'Synthetic', images: [bill, product] });
  assert.equal(b.posts.length, 3);
  for (const post of b.posts.slice(0, 2)) {
    assert.equal(post.body.getAll('image').length, 1);
    assert.equal(post.body.get('operation'), 'upload');
    assert.ok(post.body.get('image').size < 4_000_000);
    assert.match(post.headers['Idempotency-Key'], /^order-image:/);
  }
  const order = b.posts[2]; assert.equal(order.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(order.body).images, [bill, product]);
  assert.ok(order.body.length < 1000); assert.match(order.headers['Idempotency-Key'], /^order-create:/);
});

test('oversized and unsupported individual images are refused before HEAD, POST or pending identity creation', async () => {
  const b = browser(() => assert.fail('Oversized image was sent'));
  await assert.rejects(b.uploadOrderCreationImage(image('large', 4_000_001), 'bill'), /4 MB/);
  await assert.rejects(b.uploadOrderCreationImage(new File(['x'], 'x.svg', { type: 'image/svg+xml' }), 'bill'), /JPEG/);
  assert.equal(b.posts.length, 0); assert.equal(b.store.data.size, 0);
});

test('overlapping selection events share one upload; completed receipt survives reload and exact file reselection', async () => {
  const gate = deferred(), b = browser(init => gate.promise.then(() => Response.json({ image: receipt(init) }, { status: 201 })));
  const first = b.uploadOrderCreationImage(image(), 'bill'), duplicate = b.uploadOrderCreationImage(image(), 'bill');
  await flush(); gate.resolve(); assert.deepEqual(plain(await first), plain(await duplicate)); assert.equal(b.posts.length, 1);
  const reload = browser(() => assert.fail('Completed upload was repeated'), b.store);
  assert.deepEqual(plain(await reload.uploadOrderCreationImage(image(), 'bill')), plain(await first)); assert.equal(reload.posts.length, 0);
});

test('lost image acknowledgement survives reload and uses the same key and bytes; changed image gets a distinct upload intent', async () => {
  const b = browser(() => { throw Error('Synthetic response loss'); });
  await assert.rejects(b.uploadOrderCreationImage(image(), 'bill'), /unconfirmed/);
  const key = b.posts[0].headers['Idempotency-Key'];
  const reload = browser(init => Response.json({ image: receipt(init) }, { status: 201 }), b.store);
  await reload.uploadOrderCreationImage(image(), 'bill');
  assert.equal(reload.posts[0].headers['Idempotency-Key'], key);
  assert.deepEqual(Buffer.from(await reload.posts[0].body.get('image').arrayBuffer()), Buffer.from(await b.posts[0].body.get('image').arrayBuffer()));
  await reload.uploadOrderCreationImage(image('changed'), 'bill');
  assert.notEqual(reload.posts[1].headers['Idempotency-Key'], key);
});

test('uploads are serialized; an uncertain provider response is retained and never retried automatically', async () => {
  const gate = deferred(), b = browser((init, n) => n === 1 ? gate.promise : Response.json({ image: receipt(init, n) }, { status: 201 }));
  const first = b.uploadOrderCreationImage(image('a'), 'bill');
  const failed = assert.rejects(first, /reconciliation/);
  // Hashing independent files may finish out of selection order. Establish the
  // first pending provider request before testing that the next is queued.
  await waitFor(() => b.posts.length === 1);
  const second = b.uploadOrderCreationImage(image('b'), 'product');
  await flush(); assert.equal(b.posts.length, 1);
  gate.resolve(Response.json({ error: 'Upload outcome requires reconciliation.' }, { status: 503 }));
  await failed; await second; assert.equal(b.posts.length, 2);
  const key = b.posts[0].headers['Idempotency-Key'];
  const reload = browser(init => { assert.equal(init.headers['Idempotency-Key'], key); return Response.json({ error: 'Upload outcome requires reconciliation.' }, { status: 503 }); }, b.store);
  await assert.rejects(reload.uploadOrderCreationImage(image('a'), 'bill'), /reconciliation/); assert.equal(reload.posts.length, 1);
});

test('platform 413 is readable for text or nested JSON and cannot erase earlier image uncertainty', async () => {
  for (const response of [() => new Response('FUNCTION_PAYLOAD_TOO_LARGE', { status: 413 }), () => Response.json({ error: { code: 'FUNCTION_PAYLOAD_TOO_LARGE' } }, { status: 413 })]) {
    const b = browser(response); await assert.rejects(b.uploadOrderCreationImage(image(), 'bill'), /too large/);
    const [state] = [...b.store.data.values()].map(JSON.parse); assert.equal(state.phase, 'rejected');
    const uncertain = browser(() => { throw Error('Unknown'); }); await assert.rejects(uncertain.uploadOrderCreationImage(image(), 'bill'));
    const reload = browser(response, uncertain.store); await assert.rejects(reload.uploadOrderCreationImage(image(), 'bill'), /earlier upload still needs review/);
    assert.equal(JSON.parse([...reload.store.data.values()][0]).phase, 'review');
  }
});

test('missing storage or malformed upload metadata stops the request; a legacy uncertain order is preserved', async () => {
  const store = storage(); store.setItem = () => { throw Error('Unavailable'); };
  const b = browser(() => assert.fail('Storage failure was bypassed'), store);
  await assert.rejects(b.uploadOrderCreationImage(image(), 'bill'), /preserve/); assert.equal(b.posts.length, 0);
  const legacy = browser(() => { throw Error('Lost legacy order response'); }, storage(), true, namingHistory.beforeSalesNaming('src/modules/orders/ui/api.ts').toString());
  await assert.rejects(legacy.createOrder({ billImages: [image('bill')], productImages: [image('product')] }));
  const bad = browser(() => { throw Error('Lost image'); });
  await assert.rejects(bad.uploadOrderCreationImage(image(), 'bill'));
  const badKey = [...bad.store.data.keys()][0]; bad.store.setItem(badKey, 'not-json');
  const malformed = browser(() => assert.fail('Malformed identity was replaced'), bad.store);
  await assert.rejects(malformed.uploadOrderCreationImage(image(), 'bill'), /previous upload needs review/);
  assert.equal(malformed.posts.length, 0);
  const original = legacy.store.getItem(pendingOrderKey);
  const next = browser(() => assert.fail('Legacy uncertainty was bypassed'), legacy.store);
  await assert.rejects(next.uploadOrderCreationImage(image('new'), 'bill'), /previous order/);
  await assert.rejects(next.createOrderFromUploadedImages({ images: refs() }), /previous order/);
  assert.equal(next.posts.length, 0);
  assert.equal(next.store.getItem(pendingOrderKey), original);
});

test('JSON order double click shares one request; uncertain retry and reload keep identity and reject changed input', async () => {
  const gate = deferred(), b = browser(() => gate.promise), input = { seller: 'Synthetic', images: refs() };
  const first = b.createOrderFromUploadedImages(input), same = b.createOrderFromUploadedImages(input);
  const failure1 = assert.rejects(first, /previous order/), failure2 = assert.rejects(same, /previous order/);
  await assert.rejects(b.createOrderFromUploadedImages({ ...input, remark: 'changed' }), /previous order/);
  await flush(); gate.reject(Error('Lost acknowledgement')); await failure1; await failure2; assert.equal(b.posts.length, 1);
  const key = b.posts[0].headers['Idempotency-Key'];
  const reload = browser(saved, b.store);
  await assert.rejects(reload.createOrderFromUploadedImages({ ...input, seller: 'Changed' }), /previous order/);
  await reload.createOrderFromUploadedImages(input); assert.equal(reload.posts[0].headers['Idempotency-Key'], key);
  await reload.createOrderFromUploadedImages(input); assert.notEqual(reload.posts[1].headers['Idempotency-Key'], key);
});

test('413 on a later order retry retains uncertainty; rejected first request permits correction', async () => {
  const input = { images: refs() }, b = browser(() => new Response('too large', { status: 413 }));
  await assert.rejects(b.createOrderFromUploadedImages(input), /too large/);
  assert.equal(JSON.parse(b.store.getItem(pendingOrderKey)).phase, 'rejected');
  const unknown = browser(() => { throw Error('Unknown commit'); }); await assert.rejects(unknown.createOrderFromUploadedImages(input));
  const retry = browser(() => new Response('too large', { status: 413 }), unknown.store);
  await assert.rejects(retry.createOrderFromUploadedImages(input), /earlier attempt still needs review/);
  assert.equal(JSON.parse(retry.store.getItem(pendingOrderKey)).phase, 'review');
});

test('selection callbacks start upload before submit; incomplete or failed images cannot create an order; success sends references once', async () => {
  const gate = deferred(), calls = [], creates = [];
  const h = componentHarness('src/modules/orders/ui/create/OrderCreatePage.tsx', { load, api: {
    MAX_ORDER_IMAGE_BYTES: 4_000_000, getPendingOrderCreationNotice: () => undefined,
    uploadOrderCreationImage: async (file, type) => { calls.push([file.name, type]); if (type === 'bill') await gate.promise; return refs().find(r => r.imageType === type); },
    createOrderFromUploadedImages: async input => { creates.push(input); return { order: { id: 'SYNTHETIC_ORDER' } }; },
  } });
  let tree = h.mount(h.module.OrderCreatePage); const fields = elements(tree, 'ImageUploadField');
  fields[0].props.onChange([{ uid: 'b', name: 'b', originFileObj: image('bill') }]);
  fields[1].props.onChange([{ uid: 'p', name: 'p', originFileObj: image('product') }]);
  assert.equal(calls.length, 2); tree = h.render();
  await elements(tree, 'Form')[0].props.onFinish({ seller: 'Synthetic' }); assert.equal(creates.length, 0);
  gate.resolve(); await flush(); tree = h.render();
  const submit = elements(tree, 'Form')[0].props.onFinish;
  await Promise.all([submit({ seller: 'Synthetic' }), submit({ seller: 'Synthetic' })]);
  assert.equal(creates.length, 1); assert.deepEqual(plain(creates[0].images), refs()); assert.equal(creates[0].billImages, undefined);
  assert.deepEqual(plain(h.navigation), ['/orders/SYNTHETIC_ORDER']); h.unmount();
});

test('failed selection stays blocked until the same file is explicitly retried', async () => {
  const selected = [{ uid: 'b', name: 'bill', originFileObj: image('bill') }];
  let attempts = 0, created = 0;
  const h = componentHarness('src/modules/orders/ui/create/OrderCreatePage.tsx', { load, api: {
    MAX_ORDER_IMAGE_BYTES: 4_000_000, getPendingOrderCreationNotice: () => undefined,
    uploadOrderCreationImage: async (file, type) => { if (type === 'bill' && ++attempts === 1) throw Error('Synthetic unconfirmed upload; same reference'); return refs().find(r => r.imageType === type); },
    createOrderFromUploadedImages: async () => { created++; return { order: { id: 'SYNTHETIC_ORDER' } }; },
  } });
  let tree = h.mount(h.module.OrderCreatePage), fields = elements(tree, 'ImageUploadField');
  fields[0].props.onChange(selected); fields[1].props.onChange([{ uid: 'p', originFileObj: image('product') }]);
  await flush(); tree = h.render();
  await elements(tree, 'Form')[0].props.onFinish({}); assert.equal(created, 0); assert.equal(attempts, 1);
  fields = elements(tree, 'ImageUploadField'); assert.match(fields[0].props.imageStates.b.error, /unconfirmed/);
  fields[0].props.onRetry(selected[0]); await flush(); tree = h.render();
  await elements(tree, 'Form')[0].props.onFinish({}); assert.equal(created, 1); assert.equal(attempts, 2); h.unmount();
});

test('bill and product counters count only completed selected uploads, including selections above the old cap', async () => {
  const gate = deferred(), creates = [], uploads = [];
  const h = componentHarness('src/modules/orders/ui/create/OrderCreatePage.tsx', { load, api: {
    MAX_ORDER_IMAGE_BYTES: 4_000_000, getPendingOrderCreationNotice: () => undefined,
    uploadOrderCreationImage: async (file, imageType) => {
      uploads.push(file.name);
      if (file.name.startsWith('product-12.')) await gate.promise;
      const id = uuid(uploads.indexOf(file.name) + 1);
      return { imageType, id, url: `https://example.invalid/${file.name}`, uploadKey: 'order-image:' + id };
    },
    createOrderFromUploadedImages: async input => { creates.push(input); return { order: { id: 'SYNTHETIC_ORDER' } }; },
  } });
  const files = type => Array.from({ length: 12 }, (_, i) => ({
    uid: type + '-' + (i + 1), originFileObj: image(type + '-' + (i + 1)),
  }));
  const bills = files('bill'), products = files('product');
  const section = field => field.type(field.props);
  const progress = (field, label) => {
    const status = elements(section(field).props.label, 'span').find(span => span.props.role === 'status');
    assert.equal(status.props['aria-label'], label + ' upload progress');
    return status.props.children;
  };
  let tree = h.mount(h.module.OrderCreatePage), fields = elements(tree, 'ImageUploadField');
  assert.equal(progress(fields[0], 'Bill images'), '0 uploaded');
  assert.equal(progress(fields[1], 'Product images'), '0 uploaded');
  for (const field of fields) assert.equal(elements(section(field), 'Upload.Dragger')[0].props.maxCount, undefined);
  fields[0].props.onChange(bills);
  fields[1].props.onChange(products);
  await flush();
  tree = h.render();
  fields = elements(tree, 'ImageUploadField');
  assert.equal(progress(fields[0], 'Bill images'), '12 of 12 uploaded');
  assert.equal(progress(fields[1], 'Product images'), '11 of 12 uploaded');
  await elements(tree, 'Form')[0].props.onFinish({});
  assert.equal(creates.length, 0);
  fields[0].props.onChange(bills.slice(1));
  gate.resolve();
  await flush();
  tree = h.render();
  fields = elements(tree, 'ImageUploadField');
  assert.equal(progress(fields[0], 'Bill images'), '11 of 11 uploaded');
  assert.equal(progress(fields[1], 'Product images'), '12 of 12 uploaded');
  await elements(tree, 'Form')[0].props.onFinish({});
  assert.equal(creates.length, 1);
  assert.equal(creates[0].images.filter(item => item.imageType === 'bill').length, 11);
  assert.equal(creates[0].images.filter(item => item.imageType === 'product').length, 12);
  assert.equal(uploads.length, 24);
  h.unmount();
});

const detailRefs = () => refs().filter(image => image.imageType === 'product');
const itemList = (orderId, images) => images.map((image, i) => ({
  id: String(i + 41), orderId, imageUrl: image.url, createdAt: '2026-12-09T00:00:00Z',
  quoteQuantity: '', deliveredQuantity: '', productCode: '',
}));

test('Order Detail reuses the per-photo upload endpoint, scoped away from a pending new order', async () => {
  const b = browser((init, n, url) => {
    assert.equal(url, '/api/orders/with-images');
    assert.equal(init.body.get('operation'), 'upload');
    return Response.json({ image: receipt(init, n) }, { status: 201 });
  });
  await assert.rejects(b.uploadOrderItemImage('ORDER/ONE', image('large', 4_000_001)), /4 MB/);
  b.store.setItem(pendingOrderKey, JSON.stringify({ version: 1, fingerprint: 'a'.repeat(64), key: 'order-create:' + uuid(9), phase: 'pending', retrySafe: true }));
  const first = await b.uploadOrderItemImage('ORDER/ONE', image('product'));
  const again = await b.uploadOrderItemImage('ORDER/ONE', image('product'));
  const other = await b.uploadOrderItemImage('ORDER/TWO', image('product'));
  assert.deepEqual(plain(first), plain(again)); assert.notEqual(first.uploadKey, other.uploadKey);
  assert.equal(b.posts.length, 2);
  assert.ok(b.store.getItem(pendingOrderKey));
});

test('an unconfirmed Order Detail save retries the same JSON and key after reload without uploading again', async () => {
  const orderId = 'ORDER/ONE', refs = detailRefs();
  const first = browser((init, _, url) => {
    assert.equal(url, '/api/orders/ORDER%2FONE/images');
    assert.deepEqual(JSON.parse(init.body), { images: refs });
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.equal(init.headers['x-stock-edit-protocol'], 'row-v1');
    throw Error('Synthetic response lost after commit');
  });
  await assert.rejects(first.addOrderItemsFromUploads(orderId, refs), /Check saved items/);
  const reloaded = browser((init, _, url) => {
    assert.equal(url, '/api/orders/ORDER%2FONE/images');
    return Response.json({ items: itemList(orderId, refs) }, { status: 201 });
  }, first.store);
  assert.equal(reloaded.pendingOrderItemCount(orderId), 1);
  assert.equal(reloaded.pendingOrderItemCount('ORDER/TWO'), 0);
  await assert.rejects(reloaded.addOrderItemsFromUploads(orderId, [{ ...refs[0], url: 'https://example.invalid/changed' }]), /previous item save/);
  assert.equal(reloaded.posts.length, 0);
  assert.deepEqual(plain(await reloaded.addOrderItemsFromUploads(orderId)), itemList(orderId, refs));
  assert.equal(reloaded.posts.length, 1);
  assert.equal(reloaded.posts[0].body, first.posts[0].body);
  assert.equal(reloaded.posts[0].headers['Idempotency-Key'], first.posts[0].headers['Idempotency-Key']);
  assert.equal(reloaded.pendingOrderItemCount(orderId), 0);
});

test('Order Detail retains identity on an invalid acknowledgement and clears only a definitive rejection', async () => {
  const orderId = 'ORDER', refs = detailRefs();
  const b = browser(() => Response.json({ items: itemList('DIFFERENT_ORDER', refs) }, { status: 201 }));
  await assert.rejects(b.addOrderItemsFromUploads(orderId, refs), /unconfirmed/);
  assert.equal(b.pendingOrderItemCount(orderId), 1);
  const rejected = browser(init => {
    assert.equal(init.headers['Idempotency-Key'], b.posts[0].headers['Idempotency-Key']);
    return Response.json({ code: 'order_attachment_rejected', error: 'Photo no longer available.' }, { status: 400 });
  }, b.store);
  await assert.rejects(rejected.addOrderItemsFromUploads(orderId), /no longer available/);
  assert.equal(rejected.pendingOrderItemCount(orderId), 0);
});

test('Order Detail selection uploads first, offers per-photo retry, and locks double-click saves', async () => {
  const refs = detailRefs(), gate = deferred(), saves = [], uploaded = [], attempts = [];
  const h = componentHarness('src/modules/orders/ui/OrderProductImageUpload.tsx', { load, api: {
    MAX_ORDER_IMAGE_BYTES: 4_000_000,
    pendingOrderItemCount: () => 0,
    uploadOrderItemImage: async (orderId, file) => {
      assert.equal(orderId, 'O1'); attempts.push(file.name);
      if (attempts.length === 1) throw Error('Synthetic photo failure');
      return refs[0];
    },
    addOrderItemsFromUploads: async (orderId, refs) => { saves.push({ orderId, refs }); return gate.promise; },
  } });
  const modal = tree => elements(tree, 'Modal')[0];
  let tree = h.mount(h.module.OrderProductImageUpload, { orderId: 'O1', onUploaded: items => uploaded.push(items) });
  elements(tree, 'Button')[0].props.onClick();
  tree = h.render();
  const picker = elements(tree, 'Upload.Dragger')[0];
  assert.equal(picker.props.beforeUpload(image('large', 4_000_001)), 'LIST_IGNORE');
  const file = { uid: 'photo', name: 'product.jpeg', originFileObj: image('product') };
  picker.props.onChange({ fileList: [file] });
  await flush();
  tree = h.render();
  assert.equal(modal(tree).props.okButtonProps.disabled, true);
  const failedPicker = elements(tree, 'Upload.Dragger')[0];
  const retry = elements(failedPicker.props.itemRender(null, file), 'Button')[0];
  retry.props.onClick(); await flush();
  tree = h.render();
  assert.deepEqual(attempts, ['product.jpeg', 'product.jpeg']);
  assert.equal(modal(tree).props.okText, 'Add items');
  assert.equal(modal(tree).props.okButtonProps.disabled, false);
  modal(tree).props.onOk(); modal(tree).props.onOk();
  assert.deepEqual(plain(saves), [{ orderId: 'O1', refs }]);
  gate.resolve(itemList('O1', refs)); await flush();
  assert.deepEqual(plain(uploaded), [itemList('O1', refs)]);
  assert.equal(modal(h.render()).props.open, false);
});

test('a reopened Order Detail modal offers Check saved items without reselecting photos', async () => {
  const calls = [], refs = detailRefs();
  const h = componentHarness('src/modules/orders/ui/OrderProductImageUpload.tsx', { load, api: {
    pendingOrderItemCount: () => 1,
    addOrderItemsFromUploads: async (orderId, refs) => { calls.push([orderId, refs]); return itemList(orderId, detailRefs()); },
  } });
  const tree = h.mount(h.module.OrderProductImageUpload, { orderId: 'O1', onUploaded: items => assert.deepEqual(items, itemList('O1', refs)) });
  elements(tree, 'Button')[0].props.onClick();
  const open = h.render();
  assert.equal(elements(open, 'Upload.Dragger').length, 0);
  const modal = elements(open, 'Modal')[0];
  assert.equal(modal.props.okText, 'Check saved items');
  modal.props.onOk(); await flush();
  assert.deepEqual(calls, [['O1', undefined]]);
});
