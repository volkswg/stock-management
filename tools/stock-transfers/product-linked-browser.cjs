/* eslint-disable @typescript-eslint/no-require-imports -- Browser fixture; no live requests or writes. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const origin = `http://127.0.0.1:${process.env.STOCK_TEST_PORT || 3203}`;
const id = '9007199254740993', path = `/products/${id}`;
const sample = { itemId: 'SAMPLE-1', movementId: 'SAMPLE-MOVE', shopKey: 'SHOP A&B',
  packingDate: '2026-12-05T18:05:00.000Z', from: 'Home', to: 'Riverside', quantity: '5', delivered: false };
const older = { ...sample, itemId: 'SAMPLE-2', movementId: 'SAMPLE-OLDER', packingDate: 'legacy value without a date', quantity: '7.5', delivered: true };
const missing = { ...older, itemId: 'SAMPLE-3', packingDate: null, quantity: null };

async function verify(browser, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640,
    timezoneId: 'UTC', hasTouch: width < 640, serviceWorkers: 'block' });
  const requests = [], unexpected = [], errors = [];
  let olderAttempts = 0, empty = false;
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET') {
      unexpected.push(`${request.method()} ${url.pathname}`); return route.abort();
    }
    if (url.pathname === `/api${path}`) return route.fulfill({ json: { product: { id, productName: 'Sample chair', productCode: 'CHR', imageUrl: '' } } });
    if (url.pathname === `/api${path}/stock`) return route.fulfill({ json: { balances: [], history: [] } });
    if (url.pathname === `/api${path}/inventory`) {
      if (!url.searchParams.has('view')) return route.fulfill({ json: { inventory: null } });
      assert.equal(url.searchParams.get('view'), 'linked-movements');
      const before = url.searchParams.get('before');
      requests.push(before);
      if (before === null) return route.fulfill({ json: { linkedMovements: empty
        ? { records: [], nextBefore: null, totalQuantity: '0' }
        : { records: [sample], nextBefore: sample.itemId, totalQuantity: '12.5' } } });
      assert.equal(before, sample.itemId);
      if (++olderAttempts === 1) return route.fulfill({ status: 503, json: { error: 'Synthetic temporary failure' } });
      return route.fulfill({ json: { linkedMovements: { records: [older, missing], nextBefore: null, totalQuantity: null } } });
    }
    if (url.pathname.startsWith('/api/')) { unexpected.push(url.pathname); return route.abort(); }
    return route.continue();
  });

  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    assert.equal((await page.goto(origin + path)).status(), 200);
    await page.getByRole('heading', { name: 'Linked movement items', exact: true }).waitFor();
    const list = page.getByRole('list', { name: 'Linked movement items' });
    const items = list.getByRole('listitem');
    const first = items.first();
    await first.getByText('Home → Riverside', { exact: true }).waitFor();
    const total = page.getByText('Total linked quantity', { exact: true }).locator('..');
    await total.getByText('12.5', { exact: true }).waitFor();
    assert.ok((await total.boundingBox()).y < (await list.boundingBox()).y);
    assert.match(await first.innerText(), /6 Dec 2026, 01:05 \(Bangkok\)/);
    assert.match(await first.innerText(), /Qty 5/);
    await first.getByText('Not delivered', { exact: true }).waitFor();
    const link = first.getByRole('link', { name: 'Open movement' });
    assert.equal(await link.getAttribute('href'), '/movements/SAMPLE-MOVE?shop=SHOP+A%26B');
    if (width < 640) assert.ok((await link.boundingBox()).height >= 44);
    assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.getByRole('button', { name: 'Load older movements' }).click();
    await page.getByText('Could not load linked movement items.', { exact: true }).waitFor();
    assert.equal(await items.count(), 1);
    await total.getByText('12.5', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await list.getByText('Packing date unavailable', { exact: true }).first().waitFor();
    await list.getByText('Quantity not set', { exact: true }).waitFor();
    await list.getByText('Delivered', { exact: true }).first().waitFor();
    assert.equal(await items.count(), 3);
    await total.getByText('12.5', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Load older movements' }).count(), 0);

    empty = true;
    await page.getByRole('button', { name: /Refresh product$/ }).click();
    await page.getByText('No movement items linked to this product yet.', { exact: true }).waitFor();
    await total.getByText('0', { exact: true }).waitFor();
    assert.equal(await items.count(), 0);
    assert.deepEqual(requests, [null, sample.itemId, sample.itemId, null]);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px Product Master linked quantity, pagination, link, retry and empty state`);
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.STOCK_CHROMIUM_EXECUTABLE, headless: true });
  try { for (const width of [390, 1280]) await verify(browser, width); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
