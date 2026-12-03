/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright smoke with no app dependencies. */
// Run against the local Next build with NODE_PATH pointing to Playwright.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

const origin = 'http://127.0.0.1:' + (process.env.STOCK_TEST_PORT || '3195');
const master = 'PACKING-SYNTHETIC-MOVEMENT', item = 'PACKING-SYNTHETIC-ITEM';
const movement = '/movements/' + master, details = '/api' + movement;
const transfer = details + '/items/' + item + '/stock-transfer';
const record = {
  movementId:item, movementMasterId:master, quantity:'2', status:'created', remark:'',
  shopId:'PACKING-SYNTHETIC-SHOP', shopName:'Test Shop', fromLocation:'Home', toLocation:'Test Shop',
  productImageUrl:'/assets/movement-image-placeholder.svg',
  createdAt:'2026-12-03T05:00:00Z', updatedAt:'2026-12-03T05:00:00Z',
  stockCounted:false, isNewArrival:false,
};
const products = [
  {id:'1',productCode:'SAMPLE-CHAIR',productName:'Sample Chair',variant:'',imageUrl:'',deletedAt:null},
  {id:'2',productCode:'SAMPLE-DESK',productName:'Sample Desk',variant:'',imageUrl:'',deletedAt:null},
];

async function verify(browser, width) {
  const context = await browser.newContext({
    viewport:{width,height:900}, isMobile:width<600, hasTouch:width<600, serviceWorkers:'block',
  });
  const errors=[], unexpected=[], writes=[];
  let product, revision=1;
  const review=()=>({
    revision:String(revision),productId:product?.id??null,productLabel:product?.productName??null,
    quantity:'2',from:'Home',to:'Test Shop',delivered:false,eligibleRoute:true,available:'7',last:null,
  });
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url()),method=request.method();
    if(url.origin!==origin){unexpected.push(url.origin);return route.abort();}
    if(method==='GET'&&url.pathname===details){
      return route.fulfill({json:{records:[record],packing:{[item]:product
        ?{id:product.id,label:product.productName,active:true,imageUrl:''}:null}}});
    }
    if(method==='GET'&&url.pathname===transfer) return route.fulfill({json:{review:review()}});
    if(method==='GET'&&url.pathname==='/api/products') return route.fulfill({json:{products}});
    if(method==='POST'&&url.pathname===transfer){
      const body=request.postDataJSON();
      assert.equal(body.mode,'link');
      assert.equal(body.revision,String(revision));
      assert.match(request.headers()['idempotency-key'],/^transfer:/);
      product=products.find(candidate=>candidate.id===body.productId);
      assert.ok(product);
      writes.push(body.mode);
      revision++;
      return route.fulfill({json:{review:review()}});
    }
    if(method!=='GET'||url.pathname.startsWith('/api/')){
      unexpected.push(method+' '+url.pathname);
      return route.abort();
    }
    return route.continue();
  });
  try {
    const page=await context.newPage();
    page.setDefaultTimeout(14000);
    page.on('pageerror',error=>errors.push(error.message));
    assert.equal((await page.goto(origin+movement+'?shop='+record.shopId)).status(),200);
    const packed=page.locator('label').filter({hasText:/^Packed$/}).getByRole('checkbox');
    const deliver=page.locator('footer[aria-label="Movement completion"] button').filter({hasText:'Mark delivered'});
    await page.getByText('Identify products before delivery',{exact:true}).waitFor();
    assert.ok(await deliver.isDisabled());
    await packed.check();
    assert.ok(await packed.isChecked());
    await packed.uncheck();
    await packed.check();
    assert.ok(await packed.isChecked());
    assert.ok(await deliver.isDisabled());
    assert.deepEqual(writes,[],'Packing is only a checklist action');

    async function link(label, candidate) {
      await page.getByRole('button',{name:label,exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'Identify restock product'});
      const chooser=dialog.getByRole('combobox',{name:'Product Master'});
      await chooser.fill(candidate.productCode);
      await page.locator('.ant-select-item-option').filter({hasText:candidate.productName}).click();
      await dialog.getByRole('button',{name:'Confirm product',exact:true}).click();
      await dialog.waitFor({state:'hidden'});
      await page.getByRole('link',{name:candidate.productName,exact:true}).waitFor();
    }

    await link('Identify product',products[0]);
    assert.ok(await packed.isChecked(),'The first product match preserves the check');
    await deliver.waitFor();
    assert.equal(await deliver.isDisabled(),false);
    await link('Change product',products[1]);
    assert.equal(await packed.isChecked(),false,'Replacing a match requires rechecking');
    assert.deepEqual(writes,['link','link']);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
  } finally {
    await context.close();
  }
}

(async()=>{
  const browser=await chromium.launch({
    executablePath:process.env.STOCK_CHROMIUM_EXECUTABLE,headless:true,
  });
  try {
    for(const width of [390,1280]) await verify(browser,width);
    console.log('PASS: Packed toggle, first link, replacement, no stock writes, and unchanged delivery gate on mobile and desktop.');
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
