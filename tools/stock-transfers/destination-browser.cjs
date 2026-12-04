/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright check with synthetic API responses. */
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const base='http://127.0.0.1:'+(process.env.STOCK_TEST_PORT||'3196');
const master='DESTINATION-SYNTHETIC',pagePath='/movements/'+master,detail='/api'+pagePath,destination=detail+'/destination';
const row=(id,shop,status='created')=>({
 movementId:id,movementMasterId:master,shopId:shop,shopName:shop,quantity:'2',status,remark:'Keep this note',
 fromLocation:'Home',toLocation:shop,productImageUrl:'/assets/movement-image-placeholder.svg',
 createdAt:'2026-12-04T01:00:00Z',updatedAt:'2026-12-04T01:00:00Z',stockCounted:false,isNewArrival:false,
});
async function run(browser,width) {
 const context=await browser.newContext({viewport:{width,height:880},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const page=await context.newPage();page.setDefaultTimeout(14000);
 const errors=[],unexpected=[],requests=[];
 let rows=[row('DEMO-A','NJ'),row('DEMO-B','NJ'),row('DEMO-C','NJ','delivered'),row('DEMO-D','YY')];
 const checkRetry=width===390;
 let conflict=true,lost=checkRetry,commits=0;const journal=new Map();
 page.on('pageerror',error=>errors.push(error.message));
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  if(url.origin!==base){unexpected.push(url.origin);return route.abort();}
  if(method==='GET'&&url.pathname===detail)return route.fulfill({json:{records:rows}});
  if(method==='GET'&&url.pathname===destination)return route.fulfill({json:{available:true,shops:[{id:'NJ',name:'NJ'},{id:'YY',name:'YY'}],
   items:rows.filter(r=>r.status==='created').map(r=>({id:r.movementId,shopId:r.shopId,revision:'1'}))}});
  if(method==='PATCH'&&url.pathname===destination){
   const body=req.postDataJSON(),key=req.headers()['idempotency-key'];assert.match(key,/^movement-destination:/);
   assert.equal(body.sourceShopId,'NJ');assert.equal(body.shopId,'YY');assert.deepEqual(body.items,[{id:'DEMO-A',revision:'1'},{id:'DEMO-B',revision:'1'}]);
   requests.push({body,key});
   if(conflict){conflict=false;return route.fulfill({status:409,json:{error:'This item is no longer eligible.',itemId:'DEMO-B'}});}
   if(journal.has(key))return route.fulfill({json:journal.get(key)});
   const movedIds=body.items.map(i=>i.id);commits++;
   rows=rows.map(r=>movedIds.includes(r.movementId)?{...r,shopId:body.shopId,shopName:body.shopId,toLocation:body.shopId}:r);
   const reply={movedIds,shopId:body.shopId,records:rows};journal.set(key,reply);
   if(lost){lost=false;return route.fulfill({status:503,contentType:'text/plain',body:'Synthetic lost acknowledgement'});}
   return route.fulfill({json:reply});
  }
  if(method!=='GET'||url.pathname.startsWith('/api/')){unexpected.push(method+' '+url.pathname);return route.abort();}
  return route.continue();
 });
 try {
  await page.goto(base+pagePath+'?shop=NJ');
  const button=(name)=>page.getByRole('button',{name,exact:true});
  const dlg=()=>page.getByRole('dialog');
  const modalButton=(label)=>dlg().locator('button').filter({hasText:new RegExp('^'+label+'$')});
  const packed=id=>page.locator('[data-needs-quantity]').filter({has:page.getByText(id,{exact:true})}).getByRole('checkbox',{name:'Packed',exact:true});
  if(!checkRetry){
   await packed('DEMO-A').check();
   await packed('DEMO-B').check();
   await page.getByRole('radio',{name:'YY · 1 item'}).click();
   await packed('DEMO-D').check();
   await page.getByRole('radio',{name:'NJ · 3 items'}).click();
  }
  const choose=async()=>{
   await button('Select items').click();
   await page.getByRole('checkbox',{name:'Select all in this shop'}).check();
   assert.ok(await page.getByRole('checkbox',{name:'Select item 03'}).isDisabled());
   await page.getByText('2 selected',{exact:true}).waitFor();
   await button('Change destination').click();
   assert.equal(await modalButton('Move 2 items').isDisabled(),true);
   await dlg().getByLabel('New destination shop').selectOption('YY');
   await modalButton('Move 2 items').click();
  };
  await choose();
  await dlg().getByText(/Item 02:.*No items were moved/).waitFor();
  assert.equal(commits,0);
  await modalButton('Back').click();
  await dlg().waitFor({state:'hidden'});
  await choose();
  if(checkRetry){
   await dlg().getByText('The save could not be confirmed. Check this same change again.').waitFor();
   await page.reload({waitUntil:'domcontentloaded'});
   await dlg().getByText(/Check the saved request for 2 items/).waitFor();
   await modalButton('Check previous change').click();
   assert.deepEqual(requests[1],requests[2]);
  }
  await page.getByText('2 items moved to YY. Packed cleared for the moved items.').waitFor();
  await page.waitForURL(/shop=YY/);
  await page.getByRole('region',{name:'YY movement items'}).getByText('DEMO-A',{exact:true}).waitFor();
  assert.equal(commits,1);
  if(!checkRetry){
   assert.equal(await packed('DEMO-A').isChecked(),false);
   assert.equal(await packed('DEMO-B').isChecked(),false);
   assert.equal(await packed('DEMO-D').isChecked(),true);
  }
  assert.equal(rows.find(r=>r.movementId==='DEMO-C').shopId,'NJ');
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
 }finally{await context.close();}
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.STOCK_CHROMIUM_EXECUTABLE,headless:true});
 try{for(const w of [320,390])await run(browser,w);}
 finally{await browser.close();}
 console.log('PASS: mobile selection, undelivered-only, atomic rejection, stable retry after reload and destination tab.');
})().catch(error=>{console.error(error);process.exitCode=1;});
