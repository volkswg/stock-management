import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import './product-name-suggestion.test.mjs';
import './order-photo-search.test.mjs';
function load(file,{imports={},globals={},source=readFileSync(file,'utf8')}={}){
 const exports={};const code=ts.transpileModule(source,{fileName:file.replace(/\.mjs$/,'.ts'),compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 new vm.Script(code).runInNewContext({exports,Error,Promise,AbortController,JSON,...globals,require(name){assert.ok(Object.hasOwn(imports,name),'Unexpected dependency '+name);return imports[name];}});return exports;
}
const {componentHarness,elements}=load('tests/helpers/component-harness.mjs',{source:readFileSync('tests/helpers/component-harness.mjs','utf8').replace(/^import .*;\n/gm,'').replace('const imports = {','const imports = {"next/link":{__esModule:true,default:"Link"},'),globals:{readFileSync,dirname,resolve,ts,canonicalPath:path=>path,loadSource:load}});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const plain=value=>JSON.parse(JSON.stringify(value));
const product={id:'1',productName:'Blue chair',productCode:'CHAIR',variant:'Blue',revision:'4',imageUrl:'/synthetic.svg',deletedAt:null};
const original={itemId:'7',orderId:'o',productCode:'ORIGINAL',imageUrl:'/synthetic.svg',revision:'8',product};
class RequestError extends Error{constructor(message,code,uncertain=false){super(message);this.code=code;this.uncertain=uncertain;}}
const other={...product,id:'2',productName:'Green chair',productCode:'GREEN',variant:'Green'};
function setup(initial=original,overrides={},aiSuggestion=false){
 let current=structuredClone(initial),pending=null;const calls=[];
 const api={CatalogueRequestError:RequestError,itemCataloguePath:()=>'/item-scope',pendingCatalogueRequest:()=>pending,readItemCatalogue:async()=>({item:structuredClone(current)}),searchCatalogue:async q=>{calls.push({type:'search',query:q});return{products:[structuredClone(product),structuredClone(other)]};},updateCatalogueProduct:async()=>{throw Error('Item selection must not edit a catalogue product');},saveItemCatalogue:async(o,id,input)=>{calls.push({type:'link',input:plain(input)});current={...current,product:input.mode==='create'?{...product,...input.product}:input.productId===other.id?other:input.productId?product:null,revision:'9'};},retryItemCatalogue:async()=>{calls.push({type:'retry',key:pending.key});pending=null;current={...current,product};},archiveCatalogueProduct:async()=>{throw Error('Item selection must not archive a catalogue product');},...overrides};
 const h=componentHarness('src/modules/orders/ui/OrderItemCatalogue.tsx',{load:(file,options)=>load(file,{
  ...options,
  imports:{...options.imports,'./catalogue-api':api,'./AiProductNameField':{AiProductNameField:'AiProductNameField'},'./OrderPhotoSearch':{OrderPhotoSearch:'OrderPhotoSearch'}},
  globals:{...options.globals,fetch:async path=>{
   assert.equal(path,'/api/products/name-suggestion');return{ok:true,json:async()=>({enabled:aiSuggestion})};
  }},
 })});
 const props={orderId:'o',itemId:'7',productCode:'ORIGINAL',onSaved:async()=>calls.push({type:'parent-refresh'}),reloadVersion:0};
 h.mount(h.module.OrderItemCatalogue,props);
 return{h,api,calls,props,get tree(){return h.render();},setCurrent(v){current=structuredClone(v);},setPending(v){pending=v;h.render(h.module.OrderItemCatalogue,{...props,reloadVersion:1});},async ready(){await flush();return this.tree;},async click(name){const button=elements(this.tree,'Button').find(b=>b.props.children===name||b.props['aria-label']===name);assert.ok(button,'Missing button '+name);button.props.onClick();await flush();return this.tree;}};
}
const footer=(b,name)=>{const modal=elements(b.tree,'Modal')[0],children=modal.props.footer.props.children;const button=(Array.isArray(children)?children:[children]).find(v=>v?.props.children===name);assert.ok(button,name);return button;};
const select=b=>elements(b.tree,'Select')[0];
const open=async b=>{await b.ready();await b.click('Change linked product: Blue chair');};
const productLink=b=>elements(b.tree,'Link').find(link=>link.props.target==='_blank');
test('the linked name opens the exact Product Master detail in a separate tab without changing the order',async()=>{
 const b=setup();await b.ready();const link=productLink(b);
 assert.equal(link.props.href,'/products/1');
 assert.equal(link.props.children,'CHAIR · Blue chair · Blue');
 assert.match(link.props['aria-label'],/opens in a new tab/);
 assert.equal(link.props.rel,'noopener noreferrer');assert.equal(link.props.prefetch,false);
 assert.equal(elements(b.tree,'Modal').length,0);assert.equal(b.calls.length,0);
 const unlinked=setup({...original,product:null});await unlinked.ready();assert.equal(productLink(unlinked),undefined);
});
test('the item pencil opens a dropdown with the current product selected, not a catalogue editor',async()=>{
 const b=setup();await b.ready();assert.equal(elements(b.tree,'Modal').length,0);await open(b);
 assert.equal(elements(b.tree,'Modal')[0].props.title,'Select linked product');assert.equal(select(b).props.value,'1');assert.deepEqual(plain(select(b).props.options.map(o=>o.value)),['1','2']);assert.equal(elements(b.tree,'Input').length,0);assert.equal(elements(b.tree,'Checkbox').length,0);assert.ok(footer(b,'Save link').props.disabled);assert.equal(b.calls.some(c=>c.type==='link'),false);
});
test('selecting another product waits for Save link, changes only the item link and closes the popup',async()=>{
 const b=setup();await open(b);select(b).props.onChange('2');assert.equal(b.calls.some(c=>c.type==='link'),false);assert.equal(footer(b,'Save link').props.disabled,false);footer(b,'Save link').props.onClick();await b.ready();assert.equal(elements(b.tree,'Modal').length,0);assert.deepEqual(b.calls.find(c=>c.type==='link'),{type:'link',input:{mode:'link',productId:'2',expectedRevision:'8'}});assert.ok(elements(b.tree,'Button').some(x=>x.props['aria-label']==='Change linked product: Green chair'));
 assert.equal(productLink(b).props.href,'/products/2');
});
test('an AI suggestion outside the manual search results can be selected and saved through the normal link action',async()=>{
 const b=setup();await open(b);
 const picker=elements(b.tree,'OrderPhotoSearch')[0];
 assert.equal(picker.props.revision,'8');
 picker.props.onSelect({...other,id:'399',productCode:'OLD-399'});
 assert.equal(select(b).props.value,'399');
 assert.equal(b.calls.some(c=>c.type==='link'),false);
 footer(b,'Save link').props.onClick();await b.ready();
 assert.equal(b.calls.find(c=>c.type==='link').input.productId,'399');
 const withoutPhoto=setup({...original,imageUrl:''});await open(withoutPhoto);
 assert.equal(elements(withoutPhoto.tree,'OrderPhotoSearch').length,0);
});
test('Cancel discards a draft selection without writes and reopens with the saved link',async()=>{
 const b=setup();await open(b);select(b).props.onChange('2');footer(b,'Cancel').props.onClick();assert.equal(elements(b.tree,'Modal').length,0);await b.click('Change linked product: Blue chair');assert.equal(select(b).props.value,'1');assert.equal(b.calls.some(c=>c.type==='link'),false);
});
test('an unlinked item opens the same dropdown; product creation stays an explicit separate step',async()=>{
 const b=setup({...original,product:null});await b.ready();await b.click('Link product');assert.equal(elements(b.tree,'Modal')[0].props.title,'Select linked product');assert.equal(select(b).props.value,undefined);assert.ok(footer(b,'Save link').props.disabled);assert.equal(elements(b.tree,'Input').length,0);
 await b.click('Create new product');assert.equal(elements(b.tree,'Select').length,0);assert.equal(elements(b.tree,'Modal')[0].props.title,'Create product');assert.deepEqual(plain(elements(b.tree,'Input').map(i=>i.props.value)),['','ORIGINAL','']);footer(b,'Choose existing product').props.onClick();await b.ready();assert.ok(select(b));
});
test('the draft product name is only saved by the existing Create and link action',async()=>{
 const b=setup({...original,product:null},{},true);
 await b.ready();await b.click('Link product');
 assert.equal(elements(b.tree,'AiProductNameField').length,0);
 await b.click('Create new product');
 await b.ready();
 const field=elements(b.tree,'AiProductNameField')[0];
 assert.equal(field.props.name,'');
 assert.equal(field.props.imageUrl,original.imageUrl);
 field.props.onChange('Green Stoneware Rice Bowl');
 assert.equal(elements(b.tree,'AiProductNameField')[0].props.name,'Green Stoneware Rice Bowl');
 assert.equal(b.calls.some(c=>c.type==='link'),false);
 footer(b,'Create and link').props.onClick();await b.ready();
 assert.deepEqual(b.calls.find(c=>c.type==='link').input,{
  mode:'create',product:{productName:'Green Stoneware Rice Bowl',productCode:'ORIGINAL',variant:''},
  useItemImage:true,confirmSimilar:false,expectedRevision:'8',
 });
});
function aiField(initialName=''){
 const requests=[];const values=[];let props;
 const h=componentHarness('src/modules/orders/ui/AiProductNameField.tsx',{
  load:(file,options)=>{let id=0;return load(file,{...options,imports:{...options.imports,
   react:{...options.imports.react,useId:()=>':ai-'+(id++)+':'},
   antd:new Proxy(options.imports.antd,{get:(target,key)=>key==='Space'?{Compact:'Space.Compact'}:target[key]}),
  }});},
  globals:{fetch:(path,options)=>new Promise(resolve=>{requests.push({path,options,resolve});})},
 });
 props={name:initialName,variant:'',orderId:'o',itemId:'7',imageUrl:original.imageUrl,disabled:false,
  onChange(value){values.push(value);props={...props,name:value};}};
 h.mount(h.module.AiProductNameField,props);
 const draw=()=>h.render(h.module.AiProductNameField,props);
 const input=()=>elements(draw(),'Input')[0];
 const button=()=>elements(draw(),'Button').find(e=>e.props['aria-label']==='Suggest name with AI');
 return {h,draw,input,button,requests,values,set(next){props={...props,...next};draw();}};
}
test('a successful AI result fills the editable name immediately without a second action',async()=>{
 const b=aiField();b.button().props.onClick();
 assert.equal(b.button().props.loading,true);
 const [r]=b.requests;assert.equal(r.path,'/api/products/name-suggestion');assert.equal(r.options.method,'POST');
 assert.equal(JSON.parse(r.options.body).itemId,'7');
 r.resolve(Response.json({suggestion:'  ชามข้าวสีเขียว  '}));await flush();
 assert.equal(b.input().props.value,'ชามข้าวสีเขียว');assert.equal(b.input().props.disabled,false);
 assert.deepEqual(b.values,['ชามข้าวสีเขียว']);
 assert.equal(b.button().props.loading,false);
 assert.deepEqual(plain(elements(b.draw(),'Button').map(e=>e.props['aria-label'])),['Suggest name with AI']);
 b.input().props.onChange({target:{value:'ชามสีเขียวทรงกลม'}});
 assert.equal(b.input().props.value,'ชามสีเขียวทรงกลม');assert.equal(b.requests.length,1);
 b.h.unmount();
});
test('the name input shares one compact control with an accessible two-sparkle button',()=>{
 const b=aiField();
 const [compact]=elements(b.draw(),'Space.Compact');assert.ok(compact);
 assert.deepEqual(plain(compact.props.children.map(child=>typeof child.type==='string'?child.type:child.type.name)),['Input','Button']);
 const button=b.button().props;
 assert.equal(button.icon.type,'svg');assert.equal(button.icon.props['data-icon'],'sparkles');
 assert.equal(button.icon.props['aria-hidden'],'true');assert.equal(button.icon.props.focusable,'false');
 assert.equal(elements(button.icon,'path').length,2);
 assert.equal(button.htmlType,'button');assert.equal(button.children,undefined);
 assert.equal(button.title,'Suggest name with AI');assert.equal(b.requests.length,0);
 b.h.unmount();
});
test('late suggestions cannot overwrite typing or fill a changed or closed form',async()=>{
 const b=aiField('Original draft');b.button().props.onClick();
 b.input().props.onChange({target:{value:'My manual name'}});
 assert.equal(b.requests[0].options.signal.aborted,true);
 b.requests[0].resolve(Response.json({suggestion:'Old result'}));await flush();
 assert.equal(b.input().props.value,'My manual name');
 b.button().props.onClick();b.set({variant:'Large'});
 assert.equal(b.requests[1].options.signal.aborted,true);
 b.requests[1].resolve(Response.json({suggestion:'Wrong variant'}));await flush();
 assert.equal(b.input().props.value,'My manual name');assert.equal(b.button().props.loading,false);
 b.button().props.onClick();b.h.unmount();
 assert.equal(b.requests[2].options.signal.aborted,true);
 b.requests[2].resolve(Response.json({suggestion:'Closed form'}));await flush();
 assert.deepEqual(b.values,['My manual name']);
});
test('a rejected or invalid suggestion preserves the manual name and re-enables the button',async()=>{
 const b=aiField('Keep this name');b.button().props.onClick();
 b.requests[0].resolve(Response.json({suggestion:'   '}));await flush();
 assert.equal(b.input().props.value,'Keep this name');assert.deepEqual(b.values,[]);
 assert.match(elements(b.draw(),'Alert')[0].props.title,/enter a name manually/);
 assert.equal(b.button().props.disabled,false);b.h.unmount();
});
test('a background label refresh does not advance the open selector item revision',async()=>{
 const b=setup();await open(b);select(b).props.onChange('2');b.setCurrent({...original,revision:'99',product:other});b.h.render(b.h.module.OrderItemCatalogue,{...b.props,reloadVersion:1});await b.ready();assert.equal(select(b).props.value,'2');footer(b,'Save link').props.onClick();await b.ready();assert.equal(b.calls.find(c=>c.type==='link').input.expectedRevision,'8');
});
test('pending requests from the previous item editor reopen recovery only and replay unchanged',async()=>{
 const b=setup();b.setPending({key:'original-product-key',path:'/api/products/1',method:'PATCH'});await b.ready();await b.click('Review pending product change');assert.equal(elements(b.tree,'Modal')[0].props.title,'Confirm previous product change');assert.equal(elements(b.tree,'Input').length,0);assert.equal(elements(b.tree,'Select').length,0);footer(b,'Retry saved request').props.onClick();await b.ready();assert.deepEqual(b.calls.find(c=>c.type==='retry'),{type:'retry',key:'original-product-key'});assert.equal(elements(b.tree,'Modal').length,0);
});
test('a link conflict requires explicit reload and discards the old draft selection',async()=>{
 const b=setup(original,{saveItemCatalogue:async()=>{throw new RequestError('Changed','product_revision_conflict');}});await open(b);select(b).props.onChange('2');footer(b,'Save link').props.onClick();await b.ready();assert.ok(select(b).props.disabled);b.setCurrent({...original,revision:'99'});footer(b,'Reload latest values').props.onClick();await b.ready();assert.equal(select(b).props.value,'1');assert.ok(footer(b,'Save link').props.disabled);
});
test('an uncertain link save hides the dropdown and offers the saved request only',async()=>{
 const b=setup(original,{saveItemCatalogue:async()=>{throw new RequestError('Uncertain',undefined,true);}});await open(b);select(b).props.onChange('2');footer(b,'Save link').props.onClick();await b.ready();assert.equal(elements(b.tree,'Select').length,0);assert.ok(footer(b,'Retry saved request'));
});
test('an acknowledged link save followed by failed refresh offers a read, not another link mutation',async()=>{
 let reads=0;const b=setup(original,{readItemCatalogue:async()=>{if(++reads>=3)throw Error('network');return{item:structuredClone(original)};}});await open(b);select(b).props.onChange('2');footer(b,'Save link').props.onClick();await b.ready();assert.equal(elements(b.tree,'Select').length,0);assert.ok(footer(b,'Refresh saved product'));assert.equal(b.calls.filter(c=>c.type==='link').length,1);
});
test('remote dropdown search ignores out-of-order results and keeps the selected product label',async()=>{
 let first,second;const b=setup(original,{searchCatalogue:q=>q==='a'?new Promise(resolve=>{first=resolve;}):q==='b'?new Promise(resolve=>{second=resolve;}):Promise.resolve({products:[product]})});await open(b);select(b).props.showSearch.onSearch('a');select(b).props.showSearch.onSearch('b');second({products:[other]});await b.ready();first({products:[]});await b.ready();assert.deepEqual(plain(select(b).props.options.map(o=>o.value)),['1','2']);assert.equal(select(b).props.value,'1');assert.equal(select(b).props.loading,false);
});
test('an archived current link remains visible but cannot be newly selected or silently saved',async()=>{
 const b=setup({...original,product:{...product,deletedAt:'2026-11-22T00:00:00Z'}});await open(b);assert.equal(select(b).props.value,'1');assert.ok(select(b).props.options.find(o=>o.value==='1').disabled);assert.ok(footer(b,'Save link').props.disabled);
});

test('the photo button loads suggestions, returns the selected product and aborts when the dialog closes',async()=>{
 const product = {...other,imageUrl:'https://drive.google.com/file/d/SyntheticReference/view'};
 const route = '/api/orders/ORDER-1/items/42/product-suggestion';
 const photoHelper = load('src/shared/lib/drive-photo-preview.ts',{globals:{URL}});
 const selected = [];
 const requests = [];
 const h = componentHarness('src/modules/orders/ui/OrderPhotoSearch.tsx',{
  load:(file,options)=>load(file,{...options,imports:{...options.imports,'@/shared/lib/drive-photo-preview':photoHelper}}),
  globals:{fetch(path,options) {
   assert.equal(path,route);
   if (!options.method) return Promise.resolve(Response.json({enabled:true}));
   return new Promise(resolve=>requests.push({options,resolve}));
  }},
 });
 h.mount(h.module.OrderPhotoSearch,{orderId:'ORDER-1',itemId:'42',revision:'8',disabled:false,onSelect:p=>selected.push(p)});
 await flush();
 const button=()=>elements(h.render(),'Button')[0];
 assert.equal(button().props.children,'Find product from photo');
 button().props.onClick();
 assert.equal(requests[0].options.headers['If-Match'],'"8"');
 assert.equal(requests[0].options.body,undefined);
 assert.equal(button().props.loading,true);
 requests[0].resolve(Response.json({suggestions:[product]}));
 await flush();
 assert.equal(elements(h.render(),'Image')[0].props.src,'https://drive.google.com/thumbnail?id=SyntheticReference&sz=w96');
 elements(h.render(),'Button')[1].props.onClick();
 assert.deepEqual(plain(selected),[product]);
 button().props.onClick();
 h.unmount();
 assert.equal(requests[1].options.signal.aborted,true);
});
