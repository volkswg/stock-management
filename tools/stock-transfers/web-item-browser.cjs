/* eslint-disable @typescript-eslint/no-require-imports -- Standalone local browser smoke with synthetic responses. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

const origin = 'http://127.0.0.1:' + (process.env.STOCK_TEST_PORT || '3219');
const master = 'WEB-MOVEMENT-TEST', shop = 'TEST-SHOP';
const pagePath = '/movements/' + master, details = '/api' + pagePath, items = details + '/items';
const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const photo = { name: 'synthetic.jpg', mimeType: 'image/jpeg', buffer: jpeg };

async function verify(browser, width, savedBeforeDisconnect) {
  const context = await browser.newContext({
    viewport: { width, height: 800 }, isMobile: width < 600, hasTouch: width < 600, serviceWorkers: 'block',
  });
  const unexpected = [], posts = [];
  let record;
  const save = key => {
    const itemId = 'MOVED-' + key.split(':')[1];
    record = {
      movementId: itemId, movementMasterId: master, shopId: shop, shopName: 'Test shop',
      fromLocation: 'Home', toLocation: 'Test shop', productImageUrl: '/assets/movement-image-placeholder.svg',
      status: 'created', quantity: '', remark: '', stockCounted: false, isNewArrival: false,
      createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
    };
    return itemId;
  };
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    if (url.origin === origin && url.pathname === items && method === 'GET') {
      return route.fulfill({ json: { sourceName: 'Home', shops: [{ id: shop, name: 'Test shop' }] } });
    }
    if (url.origin === origin && url.pathname === items && method === 'POST') {
      const key = request.headers()['idempotency-key'];
      assert.match(key, /^movement-item:[0-9a-f-]{36}$/);
      assert.match(request.headers()['content-type'], /^multipart\/form-data; boundary=/);
      assert.ok(request.postDataBuffer().includes(Buffer.from(shop)));
      assert.ok(request.postDataBuffer().includes(jpeg));
      posts.push(key);
      if (posts.length === 1) {
        if (savedBeforeDisconnect) save(key);
        return route.abort();
      }
      return route.fulfill({ status: 201, json: { itemId: save(key), shopId: shop } });
    }
    if (url.origin === origin && url.pathname === details && method === 'GET') {
      return route.fulfill({ json: { records: record ? [record] : [], packing: record ? { [record.movementId]: null } : {} } });
    }
    if (url.origin === origin && url.pathname === '/api/movements' && method === 'GET') return route.fulfill({ json: { records: [] } });
    if (url.origin === origin && !url.pathname.startsWith('/api/') && method === 'GET') return route.continue();
    unexpected.push(method + ' ' + url.pathname);
    return route.abort();
  });
  const page = await context.newPage();
  try {
    await page.goto(origin + pagePath);
    page.setDefaultTimeout(10000);
    const add = page.getByRole('button', { name: /Add item$/ });
    await add.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('From Home.', { exact: false }).waitFor();
    assert.ok((await dialog.boundingBox()).width <= width);
    assert.equal(await dialog.getByRole('button', { name: 'Upload and add item' }).isDisabled(), true);
    const photoInput = () => dialog.getByLabel('Product photo');
    await photoInput().setInputFiles(photo);
    await dialog.getByRole('button', { name: 'Upload and add item' }).click({ clickCount: 2 });
    await dialog.getByText('The previous upload has not been confirmed').waitFor();
    assert.equal(posts.length, 1);
    await page.reload();
    await add.click();
    await dialog.getByText('The previous upload has not been confirmed').waitFor();
    await dialog.getByText('From Home.', { exact: false }).waitFor();
    if (savedBeforeDisconnect) {
      await dialog.getByRole('button', { name: 'Check saved item' }).click();
    } else {
      await photoInput().setInputFiles({ ...photo, buffer: Buffer.concat([jpeg, Buffer.from([1])]) });
      await dialog.getByRole('button', { name: 'Check and retry same photo' }).click();
      await dialog.getByText('Reselect the same original photo and shop to check the pending item.').waitFor();
      assert.equal(posts.length, 1);
      await photoInput().setInputFiles(photo);
      await dialog.getByRole('button', { name: 'Check and retry same photo' }).click();
    }
    await page.getByText('Item added. Enter its quantity and identify the product when ready.').waitFor();
    await page.getByText('1 item needs a quantity').waitFor();
    assert.deepEqual(posts, savedBeforeDisconnect ? [posts[0]] : [posts[0], posts[0]]);
    assert.deepEqual(unexpected, []);
  } catch (error) {
    console.error('Synthetic browser page:', (await page.locator('body').innerText()).slice(0, 1500), 'requests:', unexpected);
    throw error;
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.STOCK_CHROMIUM_EXECUTABLE, headless: true });
  try {
    await verify(browser, 390, false);
    await verify(browser, 1280, true);
    console.log('Web movement item: mobile retry, desktop reconciliation and existing movement details passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
