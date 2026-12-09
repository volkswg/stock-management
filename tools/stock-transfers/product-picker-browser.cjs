/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright for a synthetic local app only. */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const base=process.env.STOCK_PICKER_BROWSER_ORIGIN??'http://127.0.0.1:3237';
assert.equal(new URL(base).hostname,'127.0.0.1');
const master='UAT-PICKER-MOVEMENT',item='UAT-PICKER-ITEM';
const pagePath='/movements/'+master,detail='/api'+pagePath;
const sample={movementId:item,movementMasterId:master,shopId:'UAT-SHOP',shopName:'UAT Shop',
 fromLocation:'Home',toLocation:'UAT Shop',productImageUrl:'/assets/movement-ai-uat/red-label.png',
 createdAt:'2026-12-07T01:00:00Z',updatedAt:'2026-12-07T01:00:00Z',quantity:'1',
 remark:'',stockCounted:false,isNewArrival:false,status:'created'};

async function verify(browser,width){
 const context=await browser.newContext({viewport:{width,height:850},isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
 const requests=[],writes=[];
 let failNext=width<600;
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==base)return route.abort();
  if(!['GET','HEAD'].includes(req.method())){writes.push(req.method());return route.abort();}
  if(url.pathname===detail)return route.fulfill({json:{records:[sample],packing:{[item]:null}}});
  if(url.pathname==='/api/movements')return route.fulfill({json:{records:[]}});
  if(url.pathname===detail+'/items/'+item+'/product-suggestion')return route.fulfill({json:{enabled:false}});
  if(url.pathname===detail+'/items/'+item+'/stock-transfer')return route.fulfill({json:{review:{revision:'1',productId:null,last:null}}});
  if(url.pathname==='/api/products'){
   const q=url.searchParams.get('q'),after=url.searchParams.get('after');
   assert.equal(url.searchParams.get('paged'),'1');
   requests.push({q,after});
   if(after==='30'&&failNext){failNext=false;return route.fulfill({status:503,json:{error:'Synthetic catalogue outage'}});}
   const start=q==='Special'?100:1+Number(after??0),end=q==='Special'?100:Math.min(start+29,65);
   return route.fulfill({json:{
    products:Array.from({length:end-start+1},(_,idx)=>{
     const id=String(start+idx);
     return {id,productCode:'P'+id,productName:q==='Special'?'Special result':'Product '+id,variant:'',
      imageUrl:'/assets/movement-ai-uat/chair-red.png',deletedAt:null};
    }),
    nextCursor:end<65?String(end):null,
   }});
  }
  if(url.pathname.startsWith('/api/'))return route.abort();
  return route.continue();
 });
 try {
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  assert.equal((await page.goto(base+pagePath,{waitUntil:'domcontentloaded',timeout:60000})).status(),200);
  await page.getByRole('button',{name:'Identify product',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'Identify product',exact:true});
  const select=dialog.getByRole('combobox',{name:'Product Master'});
  await select.click();
  const popup=page.locator('.ant-select-dropdown:visible');
  const products=popup.getByRole('option');
  const holder=popup.locator('.rc-virtual-list-holder');
  async function scrollBottom(){
   await holder.evaluate(el=>{
    el.scrollTop=el.scrollHeight;
    // Duplicate notifications must not start another request for the same cursor.
    el.dispatchEvent(new Event('scroll'));
    el.dispatchEvent(new Event('scroll'));
   });
  }
  await products.nth(29).waitFor({state:'attached'});
  assert.equal(await products.count(),30);
  assert.deepEqual(requests,[{q:'',after:null}]);
  await scrollBottom();
  if(width<600){
   await popup.getByText('Synthetic catalogue outage').waitFor();
   assert.deepEqual(requests.at(-1),{q:'',after:'30'});
   await popup.getByRole('button',{name:'Retry products'}).click();
   if(!await popup.isVisible())await select.click();
  }
  await products.nth(59).waitFor({state:'attached'});
  assert.equal(await products.count(),60);
  await scrollBottom();
  await products.nth(64).waitFor({state:'attached'});
  await scrollBottom();
  assert.equal(await products.count(),65);
  const expected=width<600?[null,'30','30','60']:[null,'30','60'];
  assert.deepEqual(requests.map(request=>request.after),expected);
  await popup.getByRole('option',{name:'P63 · Product 63',exact:true}).click();
  await dialog.getByRole('img',{name:'Product Master reference photo'}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Link product',exact:true}).isEnabled(),true);
  await select.fill('Special');
  await popup.getByRole('option',{name:'P100 · Special result',exact:true}).waitFor();
  assert.deepEqual(requests.at(-1),{q:'Special',after:null});
  assert.equal(await products.count(),1);
  await dialog.getByRole('img',{name:'Product Master reference photo'}).waitFor();
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS Movement Product Master pagination at '+width+'px');
 }finally{await context.close();}
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
 try{for(const width of [1280,390])await verify(browser,width);}
 finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
