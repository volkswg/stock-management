/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright on a local app or approved protected preview. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const configuredOrigin = process.env.AI_MOVEMENT_UAT_ORIGIN ?? process.env.STOCK_MOVEMENT_AI_UAT_ORIGIN;
const local = !configuredOrigin;
const base = configuredOrigin || 'http://127.0.0.1:3222';
const development = process.env.VERCEL_OIDC_TOKEN;
assert.ok(local || (/^https:\/\/stock-management-[a-z0-9]+-volkswgs-projects\.vercel\.app$/.test(base) && development));
const master = 'UAT-TRANSFER-AI-DEMO-20261207', item = 'UAT-TRANSFER-AI-ITEM-20261207-A';
const pageUrl = '/movements/' + master, detail = '/api' + pageUrl;
const api = detail + '/items/' + item + '/product-suggestion';
const stock = detail + '/items/' + item + '/stock-transfer';
const synthetic = { id: '19', productCode: 'UAT-TRANSFER-AI-CHAIR-RED', productName: 'Folding chair',
  imageUrl: '/assets/movement-ai-uat/chair-red.png', variant: 'Red' };
const sample = { movementId: item, movementMasterId: master, shopId: 'UAT-SHOP', shopName: 'UAT Shop',
  fromLocation: 'Home', toLocation: 'UAT Shop', productImageUrl: '/assets/movement-ai-uat/red-label.png',
  createdAt: '2026-12-07T01:00:00Z', updatedAt: '2026-12-07T01:00:00Z', quantity: '1',
  remark: '', stockCounted: false, isNewArrival: false, status: 'created' };

async function verify(browser, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 600, hasTouch: width < 600, serviceWorkers: 'block' });
  const blocked = [], errors = [];
  let calls = 0;
  let heldCataloguePage;
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (url.origin !== base) return route.abort();
    if (url.pathname === api && method === 'POST') {
      calls++;
      assert.equal(req.postData(), null);
      if (calls === 3) return route.fulfill({ status: 429, json: { error: 'The AI limit was reached or the bridge is busy. Search manually.' } });
      if (calls === 4) return route.fulfill({ status: 504, json: {
        error: 'The AI engine timed out while comparing the product photos.',
        code: 'engine_timeout', errorSource: 'ai_engine', phase: 'rank',
      } });
      return route.fulfill({ json: {
        suggestions: calls === 1 ? [synthetic] : [],
        usage: { calls: calls, inputTokens: 410, outputTokens: 52 },
      } });
    }
    if (!['GET','HEAD'].includes(method)) { blocked.push(method+' '+url.pathname); return route.abort(); }
    if (url.pathname.startsWith('/api/')) {
      if (local) {
        if (url.pathname === detail) return route.fulfill({ json: { records: [sample], packing: { [item]: null } } });
        if (url.pathname === '/api/movements') return route.fulfill({ json: { records: [] } });
        if (url.pathname === '/api/products') {
          const held=heldCataloguePage;
          if (held && url.searchParams.get('q')===held.query) {
            await held.pending;
            return route.fulfill(held.response);
          }
          return route.fulfill({ json: { products: [synthetic], nextCursor: null } });
        }
        if (url.pathname === api) return route.fulfill({ json: { enabled: true } });
        if (url.pathname === stock) return route.fulfill({ json: { review: { revision: '1', productId: null, last: null } } });
      } else if (![detail,'/api/movements','/api/products',api,stock].includes(url.pathname)) {
        return route.abort();
      }
    }
    const auth = local ? {} : { 'x-vercel-trusted-oidc-idp-token': development };
    return route.continue({ headers: { ...req.headers(), ...auth } });
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(14000);
  try {
    assert.equal((await page.goto(base+pageUrl,{waitUntil:'domcontentloaded',timeout:60000})).status(),200);
    const opener=page.getByRole('button',{name:'Identify product',exact:true});
    await opener.first().waitFor();
    let field;
    if(local)field=opener.first();
    else field=page.locator('div.ant-card').filter({hasText:'Case A · Readable SKU'}).getByRole('button',{name:'Identify product',exact:true});
    await field.click();
    const dialog = page.getByRole('dialog',{name:'Identify product',exact:true});
    const picker=dialog.getByRole('combobox',{name:'Product Master'});
    const suggest=dialog.getByRole('button',{name:/Suggest with AI/});
    const comparison=dialog.getByRole('group',{name:'Photo comparison'});
    await suggest.click({trial:true}); // Wait for the opening animation without making an AI request.
    const [pickerBox,suggestBox,comparisonBox,dialogBox]=await Promise.all([
      picker.boundingBox(),suggest.boundingBox(),comparison.boundingBox(),dialog.boundingBox(),
    ]);
    assert.ok(Math.abs(pickerBox.y+pickerBox.height/2-suggestBox.y-suggestBox.height/2)<=4,'Search and AI share one row');
    assert.ok(pickerBox.x+pickerBox.width<=suggestBox.x&&suggestBox.x+suggestBox.width<=Math.min(width,dialogBox.x+dialogBox.width),'Both controls fit without overlap');
    assert.ok(suggestBox.y+suggestBox.height<comparisonBox.y,'The picker row comes before the photo comparison');
    assert.equal(await dialog.getByText('Request photo',{exact:true}).count(),1);
    assert.equal(await dialog.getByText('Product photo',{exact:true}).count(),1);
    assert.equal(await dialog.getByText(/Use the staff request photo/).count(),0);
    await suggest.click();
    const result=dialog.getByRole('button',{name:/Folding chair.*Red/});
    await result.waitFor();
    await dialog.getByText('1 AI call · 410 in / 52 out tokens',{exact:true}).waitFor();
    const confirm=dialog.getByRole('button',{name:'Link product',exact:true});
    assert.equal(await confirm.isDisabled(),true,'AI cannot silently pick or save the link');
    await result.click();
    await dialog.getByRole('img',{name:'Product Master reference photo'}).waitFor();
    assert.equal(await confirm.isEnabled(),true);
    assert.ok((await dialog.boundingBox()).width<=width);
    await suggest.click();
    await dialog.getByText('No match. Search manually.',{exact:true}).waitFor();
    await suggest.click();
    await dialog.getByText('The AI limit was reached or the bridge is busy. Search manually.').waitFor();
    await suggest.click();
    await dialog.getByText('The AI engine timed out while comparing the product photos.').waitFor();
    assert.equal(await picker.isEnabled(),true);
    const menu=page.locator('.ant-select-dropdown:visible');
    if(local) {
      const pendingSearch=async(query,response)=>{
        let release;
        const pending=new Promise(resolve=>{release=resolve;});
        heldCataloguePage={query,response,pending};
        const request=page.waitForRequest(req=>new URL(req.url()).pathname==='/api/products' &&
          new URL(req.url()).searchParams.get('q')===query);
        try {
          await picker.fill(query);
          await request;
          await menu.getByText('Searching products…',{exact:true}).waitFor();
          assert.equal(await menu.getByText(/No data|No products found/).count(),0);
        } finally {
          heldCataloguePage=undefined;
          release();
        }
      };
      await pendingSearch('Slow Folding',{json:{products:[synthetic],nextCursor:null}});
      await page.getByRole('option',{name:/Folding chair.*Red/}).waitFor();
      await pendingSearch('Missing chair',{json:{products:[],nextCursor:null}});
      await menu.getByText('No products found',{exact:true}).waitFor();
      await pendingSearch('Failed chair',{status:503,json:{error:'Catalogue temporarily unavailable'}});
      await menu.getByText('Catalogue temporarily unavailable',{exact:true}).waitFor();
      assert.equal(await menu.getByText('No products found',{exact:true}).count(),0);
      await menu.getByRole('button',{name:'Retry products',exact:true}).click();
      await page.getByRole('option',{name:/Folding chair.*Red/}).waitFor();
    }
    await picker.fill('Folding');
    const option=page.getByRole('option',{name:/Folding chair.*Red/});
    await option.click({trial:true});
    const menuBox=await menu.boundingBox();
    assert.ok(menuBox.width>=Math.min(280,width-64)&&menuBox.x>=0&&menuBox.x+menuBox.width<=width,`Results fit at ${width}px: ${JSON.stringify(menuBox)}`);
    await option.click();
    assert.equal(await confirm.isEnabled(),true);
    assert.equal(calls,4);
    assert.deepEqual(errors,[]);
    assert.deepEqual(blocked,[],'No record changes or provider calls');
    console.log(`PASS ${width}px: inline picker, comparison, manual search${local?' loading, empty and retry states':''} and AI error handling`);
  } finally { await context.close(); }
}

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.STOCK_CHROMIUM_EXECUTABLE,headless:true});
 try { await verify(browser,320); await verify(browser,390); await verify(browser,1280); }
 finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
