/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright smoke with no app dependencies. */
// Run against the local Next build with NODE_PATH pointing to Playwright.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

const origin = 'http://127.0.0.1:' + (process.env.STOCK_TEST_PORT || '3195');
const master = 'PACKING-SYNTHETIC-MOVEMENT', item = 'PACKING-SYNTHETIC-ITEM';
const movement = '/movements/' + master, details = '/api' + movement;
const transfer = details + '/items/' + item + '/stock-transfer';
const record = {
  movementId:item, movementMasterId:master, quantity:'2', status:'created', remark:'Packing note remains visible',
  shopId:'PACKING-SYNTHETIC-SHOP', shopName:'Test Shop', fromLocation:'Home', toLocation:'Test Shop',
  productImageUrl:'/assets/movement-ai-uat/chair-red.png',
  createdAt:'2026-12-03T05:00:00Z', updatedAt:'2026-12-03T05:00:00Z',
  stockCounted:false, isNewArrival:false,
};
const products = [
  {id:'1',productCode:'SAMPLE-CHAIR',productName:'Sample Chair',variant:'Blue',imageUrl:'https://drive.google.com/file/d/PRODUCT_PICKER_CHAIR/view?resourcekey=0-CHAIR',deletedAt:null},
  {id:'2',productCode:'SAMPLE-DESK',productName:'Sample Desk',variant:'',imageUrl:'',deletedAt:null},
  {id:'3',productCode:'SAMPLE-LAMP',productName:'Sample Lamp',variant:'',imageUrl:'https://drive.google.com/file/d/PRODUCT_PICKER_BROKEN/view',deletedAt:null},
];
const thumb=(size)=>'https://drive.google.com/thumbnail?id=PRODUCT_PICKER_CHAIR&sz=w'+size+'&resourcekey=0-CHAIR';

async function verify(browser, width) {
  const context = await browser.newContext({
    viewport:{width,height:width<600?700:900}, isMobile:width<600, hasTouch:width<600, serviceWorkers:'block',
  });
  const errors=[], unexpected=[], writes=[];
  let product, revision=1, delivered=false, archived=false, quantity='';
  const currentRecord=()=>({...record,quantity,status:delivered?'delivered':'created'});
  const review=()=>({
    revision:String(revision),productId:product?.id??null,productLabel:product?.productName??null,
    quantity,from:'Home',to:'Test Shop',delivered,eligibleRoute:true,available:'7',last:null,
  });
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url()),method=request.method();
    if(method==='GET'&&[thumb(96),thumb(600)].includes(url.href)){
      return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#157347"/></svg>'});
    }
    if(method==='GET'&&url.href==='https://drive.google.com/thumbnail?id=PRODUCT_PICKER_BROKEN&sz=w96'){
      return route.fulfill({status:403,contentType:'text/html',body:'Synthetic image permission failure'});
    }
    if(url.origin!==origin){unexpected.push(url.origin+url.pathname);return route.abort();}
    if(method==='GET'&&url.pathname==='/products/'+products[1].id){
      return route.fulfill({contentType:'text/html',body:'<title>Synthetic Product Master detail</title>'});
    }
    if(method==='GET'&&url.pathname===details){
      return route.fulfill({json:{records:[currentRecord()],packing:{[item]:product
        ?{id:product.id,label:product.productName,active:!archived,imageUrl:''}:null}}});
    }
    if(method==='PATCH'&&url.pathname===details){
      assert.deepEqual(request.postDataJSON(),{status:'delivered'});
      assert.equal(product,undefined,'Delivery does not require a Product Master link');
      writes.push('deliver');
      delivered=true;
      revision++;
      return route.fulfill({json:{movementMaster:{deliverDateTime:'2026-12-03T05:00:00Z'},records:[currentRecord()]}});
    }
    if(method==='GET'&&url.pathname===transfer) return route.fulfill({json:{review:review()}});
    if(method==='GET'&&url.pathname===details+'/items/'+item+'/product-suggestion') return route.fulfill({json:{enabled:false}});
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
    const completion=page.getByRole('contentinfo',{name:'Movement completion'});
    const deliver=completion.getByRole('button',{name:/Mark delivered/});
    const pending=page.getByText('1 item still needs product identification',{exact:true});
    await completion.getByRole('button',{name:'Add quantities',exact:true}).waitFor();
    assert.equal(await deliver.count(),0,'Missing quantity still blocks delivery');
    quantity='2';
    await page.reload();
    await pending.waitFor();
    await deliver.waitFor();
    const productPanel=page.getByRole('button',{name:/^Identify Product Master item/});
    const identify=page.getByRole('button',{name:'Identify product',exact:true});
    const itemPhoto=page.getByRole('img',{name:'Staff request photo for item 1',exact:true});
    await identify.waitFor();
    assert.equal(await productPanel.getAttribute('aria-expanded'),'true','Unlinked items start expanded');
    assert.ok(await itemPhoto.evaluate(async img=>{await img.decode();return img.naturalWidth>=300;}));
    const src=await itemPhoto.getAttribute('src');
    await productPanel.click();
    await identify.waitFor({state:'hidden'});
    assert.equal(await productPanel.getAttribute('aria-expanded'),'false');
    assert.equal(await productPanel.getByText('Not linked',{exact:true}).isVisible(),true);
    assert.equal(await itemPhoto.getAttribute('src'),src);
    assert.ok(await itemPhoto.isVisible());
    assert.ok(await packed.isVisible());
    assert.ok(await page.getByText('2 pieces',{exact:true}).isVisible());
    assert.ok(await page.getByText('Packing note remains visible',{exact:true}).isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(writes,[],'Collapsing does not save or change the movement');
    await productPanel.press('Enter');
    await identify.waitFor();
    assert.equal(await productPanel.getAttribute('aria-expanded'),'true');
    assert.equal(await deliver.isDisabled(),false);
    await packed.check();
    assert.ok(await packed.isChecked());
    await packed.uncheck();
    await packed.check();
    assert.ok(await packed.isChecked());
    assert.equal(await deliver.isDisabled(),false);
    assert.deepEqual(writes,[],'Packing is only a checklist action');
    await deliver.click();
    await page.getByText('All items across all shops will be marked delivered. This does not post stock transfers.').waitFor();
    await page.locator('.ant-popconfirm-buttons').getByRole('button',{name:'Mark delivered',exact:true}).click();
    await completion.getByText('Movement delivered',{exact:true}).waitFor();
    assert.ok(await pending.isVisible(),'Unidentified items remain visible after delivery');
    assert.deepEqual(writes,['deliver'],'Delivery does not write stock or link a product');

    async function link(label, candidate) {
      if(await productPanel.getAttribute('aria-expanded')==='false')await productPanel.click();
      await page.getByRole('button',{name:label,exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'Identify product',exact:true});
      const chooser=dialog.getByRole('combobox',{name:'Product Master'});
      const comparison=dialog.getByRole('group',{name:'Photo comparison'});
      const staffPhoto=comparison.getByRole('img',{name:'Staff request photo',exact:true});
      await staffPhoto.waitFor();
      assert.equal(await comparison.getAttribute('data-expanded'),'false');
      const compactWidth=await dialog.evaluate(el=>el.offsetWidth);
      const compactHeight=await staffPhoto.evaluate(img=>img.offsetHeight);
      if(candidate.id==='1'){
        await chooser.click();
        const results=page.getByRole('listbox');
        const chair=results.getByRole('option',{name:'SAMPLE-CHAIR · Sample Chair · Blue',exact:true});
        const desk=results.getByRole('option',{name:'SAMPLE-DESK · Sample Desk',exact:true});
        const lamp=results.getByRole('option',{name:'SAMPLE-LAMP · Sample Lamp',exact:true});
        await chair.waitFor();
        const image=chair.locator('img');
        assert.equal(await image.getAttribute('src'),thumb(96));
        assert.equal(await image.getAttribute('loading'),'lazy');
        await image.evaluate(img=>img.decode());
        assert.ok(await chair.evaluate(option=>option.offsetHeight>=44),'Options are at least 44px tall before popup animation');
        await desk.locator('[aria-label="picture"]').waitFor({state:'attached'});
        await lamp.locator('[aria-label="picture"]').waitFor({state:'attached'});
        assert.equal(await desk.locator('img').count(),0);
        assert.equal(await lamp.locator('img').count(),0);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
        assert.deepEqual(writes,['deliver'],'Previewing options does not change the linked product');
        await image.click();
      }else{
        await chooser.fill(candidate.productCode);
        await page.locator('.ant-select-item-option').filter({hasText:candidate.productName}).click();
      }
      if(candidate.id==='1'){
        const photo=dialog.getByRole('img',{name:'Product Master reference photo',exact:true});
        assert.equal(await photo.getAttribute('src'),thumb(600));
        await photo.evaluate(img=>img.decode());
        assert.equal(await staffPhoto.getAttribute('src'),record.productImageUrl);
        assert.equal(await comparison.getAttribute('data-expanded'),'true');
        const height=await photo.evaluate(img=>img.offsetHeight);
        assert.ok(height>=210 && height>compactHeight);
        assert.equal(await staffPhoto.evaluate(img=>img.offsetHeight),height);
        const columns=await comparison.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
        assert.equal(columns,width<600?1:2);
        if(width>=600)assert.ok((await dialog.evaluate(el=>el.offsetWidth))>compactWidth+200);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        assert.equal(await dialog.getByRole('link',{name:'Open in Drive'}).getAttribute('href'),products[0].imageUrl);
      }
      await dialog.getByRole('button',{name:'Link product',exact:true}).click();
      await dialog.waitFor({state:'hidden'});
      await page.getByRole('link',{name:candidate.productName,exact:true}).waitFor();
    }

    await link('Identify product',products[0]);
    assert.ok(await packed.isChecked(),'The first product match preserves the check');
    await pending.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'Stock transfer',exact:true}).click();
    const stock=page.getByRole('dialog',{name:'Stock transfer'});
    const post=stock.getByRole('button',{name:'Post stock transfer',exact:true});
    await post.waitFor();
    assert.equal(await post.isDisabled(),false,'Posting remains a separate action after identification');
    await stock.getByRole('button',{name:'Close',exact:true}).click();
    await stock.waitFor({state:'hidden'});
    await link('Change product',products[1]);
    assert.equal(await packed.isChecked(),false,'Replacing a match requires rechecking');
    assert.deepEqual(writes,['deliver','link','link']);
    await page.reload();
    await productPanel.getByText('Sample Desk',{exact:true}).waitFor();
    assert.equal(await productPanel.getAttribute('aria-expanded'),'false','Linked items start collapsed');
    const change=page.getByRole('button',{name:'Change product',exact:true});
    assert.equal(await change.isVisible(),false);
    assert.ok(await itemPhoto.isVisible());
    await productPanel.click();
    await change.waitFor();
    const productLink=page.getByRole('link',{name:'Sample Desk',exact:true});
    assert.equal(await productLink.getAttribute('href'),'/products/'+products[1].id);
    assert.equal(await productLink.getAttribute('target'),'_blank');
    assert.equal(await productLink.getAttribute('rel'),'noopener noreferrer');
    const movementUrl=page.url();
    const [productPage]=await Promise.all([page.waitForEvent('popup'),productLink.click()]);
    await productPage.waitForURL(origin+'/products/'+products[1].id);
    assert.equal(await productPage.evaluate(()=>window.opener===null),true);
    assert.equal(page.url(),movementUrl,'The original tab stays on Movement Detail');
    assert.equal(await productPanel.getAttribute('aria-expanded'),'true');
    assert.ok(await itemPhoto.isVisible());
    await productPage.close();
    await productPanel.click();
    await change.waitFor({state:'hidden'});
    assert.ok(await itemPhoto.isVisible());
    archived=true;
    await page.reload();
    await productPanel.getByText('Archived',{exact:true}).waitFor();
    assert.equal(await productPanel.getAttribute('aria-expanded'),'true','Archived links keep their warning visible');
    assert.ok(await page.getByText(/This product is archived/).isVisible());
    assert.deepEqual(writes,['deliver','link','link'],'Opening a product, disclosure, and reload never write');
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
    for(const width of [320,390,1280]) {
      await verify(browser,width);
      console.log('PASS '+width+'px: Product Master opens in a new tab and the movement stays open.');
    }
    console.log('PASS: Product Master thumbnails, enlarged responsive photo comparison, and unchanged packing and linking on mobile and desktop.');
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
