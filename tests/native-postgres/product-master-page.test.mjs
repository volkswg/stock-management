import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
function load(file,{imports={},globals={},source=readFileSync(file,'utf8')}={}){const exports={};new vm.Script(ts.transpileModule(source,{fileName:file.replace(/\.mjs$/,'.ts'),compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText).runInNewContext({exports,Error,Promise,AbortController,JSON,...globals,require(name){assert.ok(Object.hasOwn(imports,name),'Unexpected dependency '+name);return imports[name];}});return exports;}
const{componentHarness,elements}=load('tests/helpers/component-harness.mjs',{source:readFileSync('tests/helpers/component-harness.mjs','utf8').replace(/^import .*;\n/gm,'').replace('const imports = {','const imports = {\"next/link\":{__esModule:true,default:\"Link\"},'),globals:{readFileSync,dirname,resolve,ts,canonicalPath:path=>path,loadSource:load}});
const photoHelper={'@/shared/lib/drive-photo-preview':load('src/shared/lib/drive-photo-preview.ts',{globals:{URL}})};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const product={id:'9007199254740993',productName:'Chair',productCode:'C1',variant:'Blue',revision:'3',imageUrl:'/synthetic.svg',deletedAt:null,excludeFromMovementAI:false};
class RequestError extends Error{constructor(message,code,uncertain=false){super(message);this.code=code;this.uncertain=uncertain;}}
function setup(overrides={}){const calls=[];const api={CatalogueRequestError:RequestError,pendingCatalogueRequest:()=>null,searchCatalogue:async q=>{calls.push(['search',q]);return{products:[structuredClone(product)]};},readCatalogueProduct:async id=>{calls.push(['read',id]);return{product:{...product,revision:'9'}};},updateCatalogueProduct:async(p,input,scope)=>{calls.push(['save',p.revision,structuredClone(input),scope]);return{product:{...p,...input,revision:'10'}};},archiveCatalogueProduct:async()=>{throw Error('Unexpected archive');},retryCatalogueRequest:async()=>{throw Error('Unexpected retry');},...overrides};const h=componentHarness('src/modules/products/ui/ProductMasterPage.tsx',{load:(file,options)=>load(file,{...options,imports:{...options.imports,...photoHelper,'../browser':api,'next/link':{__esModule:true,default:'Link'}}})});h.mount(h.module.ProductMasterPage,{});return{h,calls,get tree(){return h.render();},async ready(){await flush();return this.tree;},async edit(){const table=elements(this.tree,'Table')[0];table.props.columns.find(c=>c.key==='actions').render(null,product).props.onClick();await flush();return this.tree;}};}
const footer=(b,name)=>{const modal=elements(b.tree,'Modal')[0];const children=modal.props.footer.props.children;const button=(Array.isArray(children)?children:[children]).find(v=>v?.props.children===name);assert.ok(button,name);return button;};
test('the master lists products and loads a fresh revision only when editing',async()=>{const b=setup();await b.ready();assert.equal(elements(b.tree,'Table')[0].props.dataSource[0].id,product.id);assert.equal(elements(b.tree,'Modal').length,0);assert.equal(b.calls.some(c=>c[0]==='read'),false);await b.edit();assert.equal(elements(b.tree,'Input')[0].props.value,'Chair');elements(b.tree,'Input')[0].props.onChange({target:{value:'Edited chair'}});footer(b,'Save product').props.onClick();await b.ready();assert.deepEqual(b.calls.find(c=>c[0]==='save'),['save','9',{productCode:'C1',productName:'Edited chair',variant:'Blue',excludeFromMovementAI:false},'product-master']);assert.equal(elements(b.tree,'Modal').length,0);});
test('Cancel never issues a product mutation',async()=>{const b=setup();await b.ready();await b.edit();elements(b.tree,'Input')[0].props.onChange({target:{value:'Unsaved'}});footer(b,'Cancel').props.onClick();assert.equal(elements(b.tree,'Modal').length,0);assert.equal(b.calls.some(c=>c[0]==='save'),false);});
test('a completed but uncertain archive remains recoverable even when it is absent from the active list',async()=>{let pending=true,retries=0;const b=setup({pendingCatalogueRequest:()=>pending?{path:'/api/products/'+product.id,method:'DELETE',key:'same-key'}:null,searchCatalogue:async()=>({products:[]}),readCatalogueProduct:async()=>({product:{...product,deletedAt:'2026-11-22T00:00:00Z'}}),retryCatalogueRequest:async scope=>{assert.equal(scope,'product-master');retries++;pending=false;return{product:{...product,deletedAt:'2026-11-22T00:00:00Z'}};}});await b.ready();const review=elements(b.tree,'Button').find(c=>c.props.children==='Review saved change');assert.ok(review);review.props.onClick();await b.ready();assert.equal(elements(b.tree,'Input').length,0);footer(b,'Retry saved request').props.onClick();await b.ready();assert.equal(retries,1);assert.equal(elements(b.tree,'Modal').length,0);});
test('stale edits require an explicit reload and never adopt the new revision with an old draft',async()=>{let latest=false;const b=setup({updateCatalogueProduct:async()=>{throw new RequestError('Changed','product_revision_conflict');},readCatalogueProduct:async()=>({product:{...product,productName:latest?'Latest':'Chair',revision:latest?'99':'9'}})});await b.ready();await b.edit();footer(b,'Save product').props.onClick();await b.ready();assert.ok(elements(b.tree,'Input').every(i=>i.props.disabled));latest=true;footer(b,'Reload latest values').props.onClick();await b.ready();assert.equal(elements(b.tree,'Input')[0].props.value,'Latest');});
test('an acknowledged save with a failed list refresh offers only read recovery',async()=>{let searches=0;const b=setup({searchCatalogue:async()=>{if(++searches>1)throw Error('network');return{products:[product]};}});await b.ready();await b.edit();footer(b,'Save product').props.onClick();await b.ready();assert.equal(elements(b.tree,'Input').length,0);assert.ok(footer(b,'Refresh saved result'));assert.equal(b.calls.filter(c=>c[0]==='save').length,1);});
test('product names and stock actions open a stable product page without a stock modal',async()=>{const b=setup();await b.ready();const columns=elements(b.tree,'Table')[0].props.columns;for(const column of ['productName','stock']){const cell=columns.find(c=>c.dataIndex===column||c.key===column).render(null,product);assert.equal(cell.props.href,'/products/'+product.id);assert.equal(cell.props.onClick,undefined);}assert.equal(elements(b.tree,'ProductReceiptStock').length,0);});
function detail(read=async()=>({product:{...product,createdAt:'2026-11-29T04:00:00Z',updatedAt:'2026-11-29T04:00:00Z'}})){
 const calls=[];const h=componentHarness('src/modules/products/ui/ProductDetailPage.tsx',{load:(file,options)=>load(file,{...options,imports:{...options.imports,...photoHelper,'../browser':{CatalogueRequestError:RequestError,readCatalogueProduct:async id=>{calls.push(id);return read(id);}}}})});h.mount(h.module.ProductDetailPage,{productId:product.id});return{h,calls,get tree(){return h.render();},async ready(){await flush();return this.tree;}};
}
test('product detail preserves large IDs and presents information and stock without a modal or write',async()=>{const b=detail();await b.ready();assert.deepEqual(b.calls,[product.id]);assert.equal(elements(b.tree,'Title')[0].props.children,'Chair');const information=elements(b.tree,'Card')[0].props.children.props.children.find(x=>x?.props?.items).props.items;assert.equal(information.find(x=>x.key==='id').children,product.id);assert.equal(information.find(x=>x.key==='variant').children,'Blue');assert.equal(elements(b.tree,'ProductReceiptStock')[0].props.productId,product.id);assert.equal(elements(b.tree,'Modal').length,0);assert.equal(elements(b.tree,'Button')[0].props.href,'/products');});
test('detail read failures hide stock and can be retried without accepting an incorrect product',async()=>{let attempt=0;const b=detail(async()=>{if(++attempt===1)throw Error('Unavailable');return{product};});await b.ready();assert.equal(elements(b.tree,'Alert')[0].props.title,'Unavailable');assert.equal(elements(b.tree,'ProductReceiptStock').length,0);elements(b.tree,'Button').find(x=>x.props.children==='Refresh product').props.onClick();b.h.render();await b.ready();assert.equal(elements(b.tree,'ProductReceiptStock').length,1);const mismatch=detail(async()=>({product:{...product,id:'1'}}));await mismatch.ready();assert.equal(elements(mismatch.tree,'ProductReceiptStock').length,0);});
test('archived products retain their receipt history on the detail page',async()=>{const b=detail(async()=>({product:{...product,deletedAt:'2026-11-29T04:00:00Z'}}));await b.ready();assert.match(elements(b.tree,'Alert')[0].props.title,/archived/);assert.equal(elements(b.tree,'ProductReceiptStock')[0].props.productId,product.id);});
test('Product detail includes a scoped read-only linked-movement list for the selected product', async()=>{
 const b=detail(); await b.ready();
 assert.equal(elements(b.tree,'ProductLinkedMovements')[0].props.productId,product.id);
 assert.deepEqual(b.calls,[product.id]);
});

test('an active Product Master record with a Drive reference enables movement matching', async()=>{
 const imageUrl='https://drive.google.com/file/d/ProductReference/view';
 const b=detail(async()=>({product:{...product,imageUrl}}));
 await b.ready();
 assert.equal(elements(b.tree,'ProductLinkedMovements')[0].props.matchProduct.imageUrl,imageUrl);
 const archived=detail(async()=>({product:{...product,imageUrl,deletedAt:'2026-11-29T04:00:00Z'}}));
 await archived.ready();
 assert.equal(elements(archived.tree,'ProductLinkedMovements')[0].props.matchProduct,undefined);
});

function movementMatches(overrides={}) {
 const calls=[];
 const photo='https://drive.google.com/file/d/MovementPhoto/view';
 const match={movementId:'MATCH-MOVE',itemId:'MATCH-ITEM',shopKey:'1',from:'Home',to:'Shop',
  imageUrl:photo,quantity:'12.5',revision:'12',score:81};
 const api={
  readProductMovementSearchAvailability:async()=>({enabled:true}),
  searchProductMovements:async(id,before)=>{calls.push(['scan',id,before]);return{
   matches:[match],nextBefore:null,scanned:1,unavailablePhotos:0,referenceCount:2,
  };},
  transferPath:(master,item)=>`/api/movements/${master}/items/${item}/stock-transfer`,
  pendingTransfer:()=>null,
  readTransfer:async()=>({review:{productId:null,revision:'12',last:null}}),
  saveTransfer:async(path,command)=>{calls.push(['link',path,structuredClone(command)]);return{review:{productId:product.id}};},
  retryTransfer:async()=>assert.fail('No saved link exists'),
  ...overrides,
 };
 const h=componentHarness('src/modules/inventory/ui/ProductMovementSuggestions.tsx',{
  load:(file,options)=>load(file,{...options,globals:{...options.globals,URLSearchParams},imports:{...options.imports,...photoHelper,'../transfer-browser':api}}),
 });
 h.mount(h.module.ProductMovementSuggestions,{productId:product.id,product:{name:'Chair',imageUrl:'https://drive.google.com/file/d/ProductReference/view'},
  onLinked:()=>calls.push(['reload links'])});
 const tree=()=>h.render();
 const button=(label)=>elements(tree(),'Button').find(node=>node.props.children===label);
 return {calls,button,tree,modal:()=>elements(tree(),'Modal')[0]};
}

test('scan and review leave links untouched until the user confirms',async()=>{
 const b=movementMatches();
 await flush();
 b.button('Find matching movements').props.onClick();
 await flush();
 assert.deepEqual(b.calls,[['scan',product.id,null]]);
 assert.ok(elements(b.tree(),'Text').some(node=>node.props.children==='Qty 12.5'));
 b.button('Review match').props.onClick();
 await flush();
 assert.equal(b.modal().props.title,'Link this movement item?');
 assert.ok(elements(b.modal(),'Text').some(node=>node.props.children==='Qty 12.5'));
 assert.equal(b.calls.length,1);
 b.modal().props.onCancel();
 assert.equal(b.modal(),undefined);
 b.button('Review match').props.onClick();
 await flush();
 b.modal().props.onOk();
 await flush();
 assert.deepEqual(b.calls.slice(1),[
  ['link','/api/movements/MATCH-MOVE/items/MATCH-ITEM/stock-transfer',
   {mode:'link',productId:product.id,revision:'12',expectedPostingId:null}],
  ['reload links'],
 ]);
 assert.equal(b.button('Review match'),undefined);
});

test('review prevents confirming a movement that has been linked since the scan',async()=>{
 const b=movementMatches({readTransfer:async()=>({review:{productId:'7',revision:'13',last:null}})});
 await flush();
 b.button('Find matching movements').props.onClick();
 await flush();
 b.button('Review match').props.onClick();
 await flush();
 assert.equal(b.modal().props.okButtonProps.disabled,true);
 b.modal().props.onOk();
 await flush();
 assert.deepEqual(b.calls,[['scan',product.id,null]]);
});
test('a late detail response cannot replace the product selected by navigation',async()=>{let finish;const old=new Promise(resolve=>{finish=resolve;});const b=detail(id=>id===product.id?old:Promise.resolve({product:{...product,id:'8',productName:'Other'}}));b.h.render(b.h.module.ProductDetailPage,{productId:'8'});await b.ready();finish({product});await b.ready();assert.equal(elements(b.tree,'Title')[0].props.children,'Other');assert.equal(elements(b.tree,'ProductReceiptStock')[0].props.productId,'8');});

test('the Product Master list and detail use Drive thumbnails in both the card and zoom',async()=>{
 const source='https://drive.google.com/file/d/SYNTHETIC/view?resourcekey=0-Test';
 const row={...product,imageUrl:source};
 const b=setup();await b.ready();
 const columns=elements(b.tree,'Table')[0].props.columns;
 const listPhoto=columns.find(c=>c.key==='photo').render(null,row);
 const d=detail(async()=>({product:row}));await d.ready();
 const detailPhoto=elements(d.tree,'Image')[0];
 for(const [image,width] of [[listPhoto,320],[detailPhoto,600]]){
  assert.equal(image.props.src,`https://drive.google.com/thumbnail?id=SYNTHETIC&sz=w${width}&resourcekey=0-Test`);
  assert.equal(image.props.preview.src,'https://drive.google.com/thumbnail?id=SYNTHETIC&sz=w1600&resourcekey=0-Test');
 }
});

test('the Product Master checkbox loads the saved flag and can re-enable AI suggestions', async () => {
 const b=setup({readCatalogueProduct:async()=>({product:{...product,revision:'9',excludeFromMovementAI:true}})});
 await b.ready();
 await b.edit();
 const checkbox=elements(b.tree,'Checkbox')[0];
 assert.equal(checkbox.props.checked,true);
 assert.match(checkbox.props.children,/Exclude from Movement AI suggestions/);
 checkbox.props.onChange({target:{checked:false}});
 footer(b,'Save product').props.onClick();
 await b.ready();
 assert.deepEqual(b.calls.find(call=>call[0]==='save'),['save','9',{
  productCode:'C1',productName:'Chair',variant:'Blue',excludeFromMovementAI:false,
 },'product-master']);
});

test('the Product detail shows exclusion while keeping its Find matching movements feature', async () => {
 const imageUrl='https://drive.google.com/file/d/ProductReference/view';
 const b=detail(async()=>({product:{...product,imageUrl,excludeFromMovementAI:true}}));
 await b.ready();
 const information=elements(b.tree,'Card')[0].props.children.props.children.find(x=>x?.props?.items).props.items;
 assert.equal(information.find(item=>item.key==='movement-ai').children,'Excluded');
 assert.equal(elements(b.tree,'ProductLinkedMovements')[0].props.matchProduct.imageUrl,imageUrl);
});
