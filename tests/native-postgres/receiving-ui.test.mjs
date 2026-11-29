import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
function load(file, { imports = {}, globals = {}, source = readFileSync(file, 'utf8') } = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { fileName: file.replace(/\.mjs$/, '.ts'), compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText, { exports, Error, Promise, AbortController, JSON, ...globals, require(name) { assert.ok(Object.hasOwn(imports, name), name); return imports[name]; } });
  return exports;
}
const { componentHarness, elements } = load('tests/helpers/component-harness.mjs', { source: readFileSync('tests/helpers/component-harness.mjs', 'utf8').replace(/^import .*;\n/gm, ''), globals: { readFileSync, dirname, resolve, ts, canonicalPath: p => p, loadSource: load } });
const flush = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
const item = { id: '7', revision: '5', deliveredQuantity: '8', productId: '3', productName: 'Chair', active: true, productActive: true, received: null };
const review = { orderId: 'order', items: [item, { ...item, id: '8', productId: null, productName: '' }], locations: [{ id: '1', name: 'Warehouse', kind: 'warehouse' }] };
class RequestError extends Error { constructor(message, uncertain = false) { super(message); this.uncertain = uncertain; } }
function panel(overrides = {}, props = {}) {
  const calls = [], api = { ReceivingRequestError: RequestError, receivingPath: id => '/api/orders/' + id + '/receiving', pendingReceiving: () => null, reviewReceiving: async () => { calls.push(['read']); return structuredClone(review); }, reconcileReceiving: async (id, body) => { calls.push(['save', id, plain(body)]); return { result: { reconciliationId: '1', changedItems: 1 } }; }, retryReceiving: async path => { calls.push(['retry', path]); return { result: { reconciliationId: '1', changedItems: 1 } }; }, ...overrides };
  const h = componentHarness('src/modules/inventory/ui/OrderReceivingPanel.tsx', { load: (file, options) => load(file, { ...options, imports: { ...options.imports, '../receiving-browser': api } }) });
  h.mount(h.module.OrderReceivingPanel, { orderId: 'order', ...props });
  return { h, calls, get tree() { return h.render(); }, async ready() { await flush(); return this.tree; } };
}
const button = (b, text) => { const found = elements(b.tree, 'Button').find(x => x.props.children === text); assert.ok(found, text); return found; };
async function open(b) { button(b, 'Reconcile received stock').props.onClick(); await b.ready(); }
function select(b) { elements(b.tree, 'Select').find(x => x.props['aria-label'] === 'Receiving location').props.onChange('1'); elements(b.tree, 'Table')[0].props.rowSelection.onChange(['7']); }
test('receiving is explicit, waits for saved drafts, and never auto-reads/posts on the existing detail page', async () => {
  const b = panel({}, { disabled: true }); assert.equal(button(b, 'Reconcile received stock').props.disabled, true); assert.deepEqual(b.calls, []);
  const a = panel(); await open(a); assert.equal(a.calls.length, 1); assert.equal(button(a, 'Confirm received quantities').props.disabled, true);
  const table = elements(a.tree, 'Table')[0]; assert.equal(table.props.rowSelection.getCheckboxProps(review.items[1]).disabled, true);
  select(a); assert.equal(button(a, 'Confirm received quantities').props.disabled, false); button(a, 'Close').props.onClick(); assert.equal(a.calls.some(x => x[0] === 'save'), false);
});
test('confirm sends only selected item identities/revisions and previous totals, without rewriting order quantities', async () => {
  const b = panel(); await open(b); select(b); const confirm = button(b, 'Confirm received quantities'); confirm.props.onClick(); confirm.props.onClick(); await b.ready();
  assert.equal(b.calls.filter(x => x[0] === 'save').length, 1);
  assert.deepEqual(b.calls.find(x => x[0] === 'save'), ['save', 'order', { mode: 'reconcile', locationId: '1', note: '', items: [{ id: '7', revision: '5', expectedReceived: '0' }] }]);
  assert.equal(b.calls.filter(x => x[0] === 'read').length, 2);
});
test('pending receiving recovery hides new input and replays its stored identity only', async () => {
  const b = panel({ pendingReceiving: () => ({ key: 'original-key' }) }); await open(b);
  assert.equal(elements(b.tree, 'Select').length, 0); button(b, 'Retry saved receiving request').props.onClick(); await b.ready(); assert.ok(b.calls.some(x => x[0] === 'retry')); assert.equal(b.calls.some(x => x[0] === 'save'), false);
});
test('acknowledged writes followed by failed refresh offer only read recovery', async () => {
  let reads = 0;
  const b = panel({ reviewReceiving: async () => { if (++reads > 1) throw Error('offline'); return structuredClone(review); } });
  await open(b); select(b); button(b, 'Confirm received quantities').props.onClick(); await b.ready();
  assert.equal(button(b, 'Confirm received quantities').props.disabled, true); assert.equal(elements(b.tree, 'Select').length, 0);
  button(b, 'Refresh receiving').props.onClick(); await b.ready(); assert.equal(b.calls.filter(x => x[0] === 'save').length, 1); assert.equal(reads, 3);
});
test('reverse requires a reason and carries the previously confirmed quantity for conflict detection', async () => {
  const b = panel({ reviewReceiving: async () => ({ ...structuredClone(review), items: [{ ...item, received: { quantity: '8', productId: '3', locationId: '1' } }] }) });
  await open(b); elements(b.tree, 'Select')[0].props.onChange('reverse'); elements(b.tree, 'Table')[0].props.rowSelection.onChange(['7']); assert.equal(button(b, 'Confirm reversal').props.disabled, true);
  elements(b.tree, 'TextArea')[0].props.onChange({ target: { value: 'Count corrected' } }); button(b, 'Confirm reversal').props.onClick(); await b.ready(); assert.equal(b.calls.find(x => x[0] === 'save')[2].items[0].expectedReceived, '8');
});
test('Product Master stock totals are precision-safe and failed initial reads never display zero stock', async () => {
  for (const fail of [false, true]) {
    const api = { readProductReceipts: async () => { if (fail) throw Error('Unavailable'); return { balances: [{ productId: '1', locationId: '1', locationName: 'Warehouse', quantity: '9007199254740993' }], history: [] }; } };
    const h = componentHarness('src/modules/inventory/ui/ProductReceiptStock.tsx', { load: (file, options) => load(file, { ...options, imports: { ...options.imports, '../receiving-browser': api } }) }); h.mount(h.module.ProductReceiptStock, { productId: '1' }); await flush(); const tree = h.render();
    const total = elements(tree, 'Text').find(x => Array.isArray(x.props.children) && x.props.children[0] === 'Total confirmed received: '); assert.equal(total.props.children[1], fail ? 'Unavailable' : '9007199254740993');
  }
});
test('receiving history links to the original product detail page without another stock modal',async()=>{const b=panel({reviewReceiving:async()=>({...structuredClone(review),items:[{...item,productId:'9',received:{productId:'3',locationId:'1',quantity:'8'}}]})});await open(b);const table=elements(b.tree,'Table')[0],link=table.props.columns.find(c=>c.title==='History').render(null,{...item,productId:'9',received:{productId:'3',locationId:'1',quantity:'8'}});assert.equal(link.props.href,'/products/3');assert.equal(link.props.onClick,undefined);assert.equal(elements(b.tree,'Modal').length,1);});
