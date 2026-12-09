import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
function load(file,{imports={},globals={},source=readFileSync(file,'utf8')}={}){
 const exports={};const code=ts.transpileModule(source,{fileName:file.replace(/\.mjs$/,'.ts'),compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 new vm.Script(code).runInNewContext({exports,Error,Promise,AbortController,JSON,...globals,require(name){assert.ok(Object.hasOwn(imports,name),'Unexpected dependency '+name);return imports[name];}});return exports;
}
const {componentHarness,elements}=load('tests/helpers/component-harness.mjs',{source:readFileSync('tests/helpers/component-harness.mjs','utf8').replace(/^import .*;\n/gm,''),globals:{readFileSync,dirname,resolve,ts,canonicalPath:path=>path,loadSource:load}});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const plain=value=>JSON.parse(JSON.stringify(value));
function setup({ fail = false } = {}) {
 const calls = [], updates = [];
 const h = componentHarness('src/modules/orders/ui/[id]/OrderDetailPage.tsx', {
   api: { updateOrderDetails: async (id, input) => {
     calls.push({ id, input: plain(input) });
     if (fail) throw new Error('Save failed');
     return { order: { id, seller: input.seller, status: 'complete', totalPrice: 42, remark: '', updatedAt: 'now' } };
   } },
   load: (file, options) => load(file, { ...options, source: readFileSync(file, 'utf8') + '\nexport { OrderSeller };' }),
 });
 h.mount(h.module.OrderSeller, { order: { id: 'o', seller: 'Original' }, onUpdated: value => updates.push(plain(value)) });
 const tree = () => h.render();
 const button = name => elements(tree(), 'Button').find(b => b.props['aria-label'] === name);
 const input = () => elements(tree(), 'Input')[0];
 return { h, calls, updates, tree, button, input, async click(name) { button(name).props.onClick(); await flush(); }, change(value) { input().props.onChange({ target: { value } }); } };
}

test('seller editor opens with saved text, trims on save and updates the parent', async () => {
 const b = setup();
 await b.click('Edit seller');
 assert.equal(b.input().props.value, 'Original');
 assert.equal(b.input().props.maxLength, 100);
 assert.equal(b.button('Save seller').props.disabled, true);
 b.change('  New seller  ');
 await b.click('Save seller');
 assert.deepEqual(b.calls, [{ id: 'o', input: { seller: 'New seller' } }]);
 assert.equal(b.updates[0].seller, 'New seller');
 assert.ok(b.button('Edit seller'));
});

test('Cancel discards the draft without a request', async () => {
 const b = setup();
 await b.click('Edit seller');
 b.change('Discard');
 await b.click('Cancel seller edit');
 assert.equal(b.calls.length, 0);
 await b.click('Edit seller');
 assert.equal(b.input().props.value, 'Original');
});

test('failed saves keep the draft and show the error for retry', async () => {
 const b = setup({ fail: true });
 await b.click('Edit seller');
 b.change('Keep draft');
 await b.click('Save seller');
 assert.equal(b.input().props.value, 'Keep draft');
 assert.equal(b.updates.length, 0);
 assert.ok(elements(b.tree(), 'Text').some(t => t.props.children === 'Save failed'));
 assert.equal(b.input().props.disabled, false);
});

test('clearing the seller saves an empty string; overlength drafts cannot save', async () => {
 const b = setup();
 await b.click('Edit seller');
 b.change('x'.repeat(101));
 assert.equal(b.button('Save seller').props.disabled, true);
 b.input().props.onPressEnter();
 await flush();
 assert.equal(b.calls.length, 0);
 b.change('');
 b.input().props.onPressEnter();
 await flush();
 assert.equal(b.calls[0].input.seller, '');
});

test('an old completed price/remark reply preserves the current seller in the actual parent', () => {
 let order={id:'o',seller:'Keep current seller',status:'complete',totalPrice:42,remark:'',createdAt:'2026-11-25T00:00:00Z',updatedAt:'2026-11-25T00:00:00Z',billImages:[],productImages:[]};
 const h=componentHarness('src/modules/orders/ui/[id]/OrderDetailPage.tsx',{
  load:(file,options)=>load(file,{...options,source:readFileSync(file,'utf8')+'\nexport { OrderContent };'}),
 });
 h.mount(h.module.OrderContent,{order,shipmentPicker:{},onOrderChange:update=>{order=update(order);}});
 const child=elements(h.render(),'OrderRemark')[0];assert.ok(child);
 child.props.onUpdated({status:'complete',totalPrice:50,remark:'Saved',updatedAt:'later'});
 assert.equal(order.seller,'Keep current seller');assert.equal(order.remark,'Saved');
 child.props.onUpdated({status:'complete',seller:'',totalPrice:50,remark:'Saved',updatedAt:'latest'});
 assert.equal(order.seller,'','An explicit empty seller is still a deliberate clear');
});

const photoSizeKey='stock-order-detail-photo-size:v1';
function orderPhotoSettings(storage) {
 const order={
  id:'synthetic-detail', seller:'Synthetic order', status:'complete', totalPrice:42, remark:'',
  createdAt:'2026-11-25T00:00:00Z', updatedAt:'2026-11-25T00:00:00Z', shipmentId:null, shipment:null,
  billImages:[{id:'bill',imageUrl:'https://example.invalid/bill',createdAt:'2026-11-25T00:00:00Z'}],
  productImages:[{id:'product',imageUrl:'https://example.invalid/product',productCode:'',quoteQuantity:'2',deliveredQuantity:'2'}],
 };
 const h=componentHarness('src/modules/orders/ui/[id]/OrderDetailPage.tsx',{
  globals:{window:{localStorage:storage}},
  load:(file,options)=>load(file,{...options,source:readFileSync(file,'utf8')+'\nexport { OrderContent };'}),
 });
 h.mount(h.module.OrderContent,{order,shipmentPicker:{},onOrderChange:()=>assert.fail('Photo sizing must not edit the order')});
 return {
  slider:()=>elements(h.render(),'input').find(input=>input.props.type==='range'),
  gallery:name=>elements(h.render(),'OrderImageGallery').find(gallery=>gallery.props.ariaLabel===name),
 };
}

test('Order Detail resizes only product photo cards and remembers the size on a new mount',()=>{
 const values=new Map();
 const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
 const first=orderPhotoSettings(storage);
 assert.equal(first.slider().props.value,224);
 assert.equal(first.gallery('Product images').props.cardWidth,224);
 assert.equal(first.gallery('Bill images').props.cardWidth,undefined);
 const {min,max,step,onChange}=first.slider().props;
 assert.deepEqual({min,max,step},{min:160,max:352,step:16});
 onChange({currentTarget:{valueAsNumber:336}});
 assert.equal(first.slider().props.value,336);
 assert.equal(first.gallery('Product images').props.cardWidth,336);
 assert.equal(first.gallery('Bill images').props.cardWidth,undefined);
 assert.equal(values.get(photoSizeKey),'336');
 const reopened=orderPhotoSettings(storage);
 assert.equal(reopened.gallery('Product images').props.cardWidth,336);
});

test('invalid or blocked local storage cannot break the Order Detail slider',()=>{
 for(const bad of ['1000','unit label','225']){
  const fallback=orderPhotoSettings({getItem:()=>bad});
  assert.equal(fallback.slider().props.value,224);
 }
 const unavailable=()=>{throw new Error('Storage blocked');};
 const blocked=orderPhotoSettings({getItem:unavailable,setItem:unavailable});
 blocked.slider().props.onChange({currentTarget:{valueAsNumber:176}});
 assert.equal(blocked.gallery('Product images').props.cardWidth,176);
 blocked.slider().props.onChange({currentTarget:{valueAsNumber:10000}});
 assert.equal(blocked.gallery('Product images').props.cardWidth,176);
});
