/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright smoke with synthetic responses. */
const {chromium}=require('playwright'), assert=require('node:assert/strict');
const origin='http://127.0.0.1:'+(process.env.STOCK_TEST_PORT||'3200');

async function verify(browser,width){
 const context=await browser.newContext({viewport:{width,height:820},isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
 const queries=[],photos=[],unexpected=[],errors=[];
 try{
  await context.route('**/*',async route=>{
   const req=route.request(), url=new URL(req.url()), method=req.method();
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/api/orders'&&method==='GET'){
    queries.push(url.searchParams.get('query')??'');
    return route.fulfill({json:{orders:[],total:0,page:1,pageSize:Number(url.searchParams.get('pageSize'))}});
   }
   if(url.pathname==='/api/orders/photo-search'&&method==='GET')return route.fulfill({json:{enabled:true}});
   if(url.pathname==='/api/orders/photo-search'&&method==='POST'){
    photos.push(req.headers()['content-type']);
    return route.fulfill({json:{orders:[],unavailablePhotos:0}});
   }
   if(!url.pathname.startsWith('/api/')&&method==='GET')return route.continue();
   unexpected.push(method+' '+url.pathname);
   return route.abort();
  });
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  assert.equal((await page.goto(origin+'/orders',{waitUntil:'domcontentloaded',timeout:45000})).status(),200);
  const field=page.getByRole('textbox',{name:'Search orders',exact:true});
  const photo=page.getByRole('button',{name:'Search by photo',exact:true});
  await photo.waitFor();
  await page.waitForFunction(()=>{
   const button=document.querySelector('button[aria-label="Search by photo"]');
   const field=button?.closest('.ant-input-affix-wrapper');
   return field&&getComputedStyle(field).paddingInlineEnd==='0px';
  });
  assert.equal(await field.getAttribute('placeholder'),'Seller, user or order ref');
  const layout=await photo.evaluate(button=>{
   const field=button.closest('.ant-input-affix-wrapper'), box=button.getBoundingClientRect();
   return {prefix:!!field?.querySelector('.ant-input-prefix .anticon-search'),
    inside:field.getBoundingClientRect().right-box.right,
    divider:getComputedStyle(button,'::before').borderInlineStartWidth,
    width:box.width,height:box.height};
  });
  assert.ok(layout.prefix&&layout.inside>=0&&layout.inside<=2&&layout.width>=44&&layout.height>=44);
  assert.equal(layout.divider,'1px','Orders keeps its existing camera separator');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const query=page.waitForResponse(response=>new URL(response.url()).searchParams.get('query')==='Synthetic shop');
  await field.fill('Synthetic shop');
  await query;
  assert.ok(queries.includes('Synthetic shop'));
  await page.locator('.ant-input-suffix .ant-input-clear-icon:not(.ant-input-clear-icon-hidden)').click();
  assert.equal(await field.inputValue(),'');
  if(width>=600)await photo.focus();
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),width<600?photo.tap():page.keyboard.press('Enter')]);
  const sample=await page.evaluate(()=>{
   const canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;return canvas.toDataURL().split(',')[1];
  });
  await picker.setFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from(sample,'base64')});
  await page.getByText('No order item matched this photo.',{exact:true}).waitFor();
  assert.deepEqual(photos,['image/jpeg']);
  assert.equal(await field.isDisabled(),true);
  assert.equal(await photo.isEnabled(),true);
  await page.getByRole('button',{name:'Clear photo',exact:true}).click();
  assert.equal(await field.isEnabled(),true);
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
  console.log(`PASS ${width}px: Orders text search, clear, and inline photo picker remain usable.`);
 }finally{await context.close();}
}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.STOCK_CHROMIUM_EXECUTABLE});
 try{for(const width of [320,390,1280])await verify(browser,width);}finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
