/* eslint-disable @typescript-eslint/no-require-imports -- Opt-in Playwright with synthetic responses. */
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const base='http://127.0.0.1:3222';
const orderId='ORDER-AI-NAME-LAYOUT',itemId='101',orderPath='/orders/'+orderId,detail='/api'+orderPath;
const photo='/assets/movement-ai-uat/chair-red.png',now='2026-12-07T00:00:00Z';
const namePath='/api/products/name-suggestion';
const item={id:itemId,orderId,imageUrl:photo,quoteQuantity:'2',deliveredQuantity:'',productCode:'CHAIR',createdAt:now};
const order={id:orderId,status:'complete',seller:'Synthetic seller',totalPrice:12,remark:'',createdAt:now,
  updatedAt:now,createdBy:'synthetic',shipmentId:null,productImages:[item],billImages:[],shipment:null};

async function verify(browser,width){
 const context=await browser.newContext({viewport:{width,height:900},isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
 const errors=[],writes=[],requests=[];
 const suggestion='เก้าอี้พับสีแดง';
 await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method(),path=url.pathname;
  if(url.origin!==base)return route.abort();
  if(path===namePath&&method==='POST'){
   requests.push(request.postDataJSON());
   if(requests.length===1)return route.fulfill({json:{suggestion}});
   return route.fulfill({status:429,json:{code:'product_name_busy'}});
  }
  if(!['GET','HEAD'].includes(method)){writes.push(method+' '+path);return route.abort();}
  if(path===detail)return route.fulfill({json:{order}});
  if(path===detail+'/items/'+itemId+'/product')return route.fulfill({json:{item:{itemId,orderId,productCode:'CHAIR',imageUrl:photo,revision:'1',product:null}}});
  if(path==='/api/products')return route.fulfill({json:{products:[]}});
  if(path===namePath)return route.fulfill({json:{enabled:true}});
  if(path.startsWith('/api/'))return route.abort();
  return route.continue();
 });
 const page=await context.newPage();
 page.on('pageerror',error=>errors.push(error.message));
 try{
  assert.equal((await page.goto(base+orderPath,{waitUntil:'domcontentloaded'})).status(),200);
  await page.getByRole('button',{name:'Link product',exact:true}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByRole('button',{name:'Create new product',exact:true}).click();
  const name=dialog.getByRole('textbox',{name:'Product name',exact:true});
  const suggest=dialog.getByRole('button',{name:'Suggest name with AI',exact:true});
  const create=dialog.getByRole('button',{name:'Create and link',exact:true});
  await suggest.click({trial:true});
  assert.equal(await suggest.locator('svg[data-icon="sparkles"] path').count(),2);
  const [inputBox,buttonBox,dialogBox]=await Promise.all([name.boundingBox(),suggest.boundingBox(),dialog.boundingBox()]);
  assert.ok(Math.abs(inputBox.x+inputBox.width-buttonBox.x)<=2,'Input and AI button are joined without a gap');
  assert.ok(Math.abs(inputBox.y-buttonBox.y)<=1&&Math.abs(inputBox.height-buttonBox.height)<=1,'Input and AI button have the same height');
  assert.ok(buttonBox.width>=44&&buttonBox.height>=44&&buttonBox.x+buttonBox.width<=Math.min(width,dialogBox.x+dialogBox.width),`AI button fits with a full touch target at ${width}px: ${JSON.stringify({inputBox,buttonBox,dialogBox})}`);
  await dialog.getByRole('textbox',{name:'Product details for AI',exact:true}).click();
  assert.equal(await suggest.evaluate(button=>getComputedStyle(button).boxShadow),'none','The attached button must not cast a line below the input');
  assert.equal(await create.isDisabled(),true);
  await name.focus();
  await page.keyboard.press('Tab');
  assert.equal(await suggest.evaluate(button=>{
   const style=getComputedStyle(button);
   return document.activeElement===button&&button.matches(':focus-visible')&&style.outlineStyle!=='none'&&parseFloat(style.outlineWidth)>0;
  }),true,'Keyboard focus stays clearly visible');
  await page.keyboard.press('Enter');
  await page.waitForFunction(value=>document.querySelector('[role="dialog"] input[placeholder="Enter a product name"]')?.value===value,suggestion);
  assert.equal(await create.isEnabled(),true);
  const manual='Manual product name';
  await name.fill(manual);
  await suggest.click();
  await dialog.getByText(/AI suggestions are busy/).waitFor();
  assert.equal(await name.inputValue(),manual);
  assert.deepEqual(requests.map(r=>[r.orderId,r.itemId,r.currentName]),[[orderId,itemId,''],[orderId,itemId,manual]]);
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log(`PASS ${width}px: joined two-sparkle control, no button shadow, keyboard focus, autofill and no auto-save`);
 }finally{await context.close();}
}

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.STOCK_CHROMIUM_EXECUTABLE,headless:true});
 try{for(const width of [320,390,1280])await verify(browser,width);}finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
