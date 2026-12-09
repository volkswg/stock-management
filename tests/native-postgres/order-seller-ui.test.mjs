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

function shipmentCard({linked=true,status='draft',reject=false}={}) {
 const calls=[];
 const current={id:'old/shipment',poNumber:'PO-001',carrier:'Carrier',status};
 const next={id:'next/shipment',poNumber:'PO-002',carrier:'',status:'ready_to_ship'};
 const picker={
  listLinkableShipments:async()=>{calls.push(['list']);return {shipments:[current,next]};},
  linkOrderToShipment:async(...args)=>{calls.push(['link',...args]);if(reject)throw Error('The linked shipment changed.');},
 };
 const h=componentHarness('src/modules/orders/ui/[id]/OrderDetailPage.tsx',{
  load:(file,options)=>load(file,{...options,source:readFileSync(file,'utf8')+'\nexport { ShipmentLinkCard };'}),
 });
 h.mount(h.module.ShipmentLinkCard,{orderId:'order/123',currentShipmentId:linked?current.id:undefined,currentShipment:linked?current:undefined,shipmentPicker:picker});
 return {
  h,calls,current,next,
  edit:()=>elements(h.render(),'Button').find(b=>b.props['aria-label']==='Edit linked shipment'),
  button:name=>elements(h.render(),'Button').find(b=>b.props.children===name),
  select:()=>elements(h.render(),'Select')[0],
  link:()=>elements(h.render(),'a')[0],
 };
}
test('linked shipment shows its encoded PO link in a new tab and only loads the picker on Edit',async()=>{
 const x=shipmentCard();
 assert.equal(x.select(),undefined);
 assert.equal(x.link().props.children,'PO-001');
 assert.equal(x.link().props.href,'/shipments/old%2Fshipment');
 assert.equal(x.link().props.target,'_blank');
 assert.equal(x.link().props.rel,'noopener noreferrer');
 assert.deepEqual(x.calls,[]);
 x.edit().props.onClick();assert.ok(x.select());await flush();
 assert.equal(x.link(),undefined);
 assert.equal(x.select().props.open,true);
 assert.equal(x.select().props.value,x.current.id);
 assert.deepEqual(plain(x.select().props.options.map(o=>o.value)),[x.current.id,x.next.id]);
 assert.equal(x.button('Save link').props.disabled,true);
 x.select().props.onChange(x.next.id);
 x.button('Cancel').props.onClick();
 assert.equal(x.link().props.children,'PO-001');
 assert.equal(x.select(),undefined);
 assert.deepEqual(x.calls,[['list']]);
 x.edit().props.onClick();assert.ok(x.select());await flush();
 assert.equal(x.select().props.value,x.current.id);
 x.select().props.onChange(x.next.id);
 await x.button('Save link').props.onClick();
 assert.deepEqual(x.calls.at(-1),['link',x.next.id,'order/123',x.current.id]);
 assert.equal(x.select(),undefined);
 assert.equal(x.link().props.children,'PO-002');
 assert.equal(x.link().props.href,'/shipments/next%2Fshipment');
});

test('an unlinked order starts with its picker and a rejected edit never changes the shown link',async()=>{
 const fresh=shipmentCard({linked:false});
 await flush();
 assert.ok(fresh.select());assert.equal(fresh.link(),undefined);
 fresh.select().props.onChange(fresh.next.id);
 await fresh.button('Link order').props.onClick();
 assert.deepEqual(fresh.calls.at(-1),['link',fresh.next.id,'order/123',undefined]);
 assert.equal(fresh.link().props.children,'PO-002');
 const rejected=shipmentCard({reject:true});
 rejected.edit().props.onClick();await flush();
 rejected.select().props.onChange(rejected.next.id);
 await rejected.button('Save link').props.onClick();
 assert.ok(rejected.select());
 assert.ok(rejected.h.notifications.includes('The linked shipment changed.'));
 rejected.button('Cancel').props.onClick();
 assert.equal(rejected.link().props.children,'PO-001');
});

test('a shipment already in transit remains linked and its edit icon is disabled',()=>{
 const x=shipmentCard({status:'shipping'});
 assert.ok(x.edit().props.disabled);
 assert.equal(x.link().props.children,'PO-001');
 assert.equal(x.select(),undefined);
 assert.deepEqual(x.calls,[]);
});

test('Product images keeps the quantity switch in its header and drafts across mode changes and collapse',async()=>{
 let order={
  id:'synthetic-quantities',seller:'Synthetic',status:'complete',totalPrice:42,remark:'',
  createdAt:'2026-11-25T00:00:00Z',updatedAt:'2026-11-25T00:00:00Z',shipmentId:null,shipment:null,billImages:[],
  productImages:[{id:'product-1',imageUrl:'https://example.invalid/product',productCode:'',quoteQuantity:'12',deliveredQuantity:'9'}],
 };
 const saves=[];
 const h=componentHarness('src/modules/orders/ui/[id]/OrderDetailPage.tsx',{
  api:{updateOrderProducts:async(id,items)=>{
   saves.push({id,items:plain(items)});
   return {items:[{id:'product-1',productCode:'',quoteQuantity:'14',deliveredQuantity:'11',updatedAt:'now'}]};
  }},
  load:(file,options)=>load(file,{...options,source:readFileSync(file,'utf8')+'\nexport { OrderContent };'}),
 });
 const props=()=>({order,shipmentPicker:{},onOrderChange:update=>{order=update(order);}});
 h.mount(h.module.OrderContent,props());
 const collapse=()=>elements(h.render(h.module.OrderContent,props()),'Collapse')[0];
 const section=()=>collapse().props.items.find(item=>item.key==='products');
 const toggle=()=>elements(section().extra,'Segmented')[0];
 const input=()=>elements(section().children,'OrderItemQuantity')[0];
 const save=()=>elements(section().extra,'Button').find(b=>b.props.children==='Save');
 const dirty=(mode)=>elements(toggle().props.options.find(o=>o.value===mode).label,'ProductDirtyIndicator')[0].props.dirty;
 assert.equal(elements(section().children,'Segmented').length,0);
 assert.equal(elements(section().children,'input').find(x=>x.props.type==='range').props.value,224);
 assert.equal(toggle().props.value,'quote');
 assert.equal(input().props.quantity,12);
 input().props.onChange(14);
 toggle().props.onChange('delivered');
 assert.equal(input().props.quantity,9);
 input().props.onChange(11);
 assert.ok(dirty('quote')&&dirty('delivered'));
 assert.equal(saves.length,0);
 collapse().props.onChange(['bills']);
 assert.equal(toggle(),undefined);
 collapse().props.onChange(['bills','products']);
 assert.equal(toggle().props.value,'delivered');
 assert.equal(input().props.quantity,11);
 toggle().props.onChange('quote');
 assert.equal(input().props.quantity,14);
 assert.equal(save().props.disabled,false);
 save().props.onClick();await flush();
 assert.deepEqual(saves,[{id:order.id,items:[{id:'product-1',quoteQuantity:14,deliveredQuantity:11}]}]);
 assert.equal(save().props.disabled,true);
});
