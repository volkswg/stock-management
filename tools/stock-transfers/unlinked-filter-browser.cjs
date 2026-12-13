/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright smoke. */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

const origin = 'http://127.0.0.1:' + (process.env.STOCK_TEST_PORT || '3195');
const path = '/movements/UNLINKED-SYNTHETIC';
const detail = '/api' + path;
const product = { id: '41', label: 'Synthetic Product', imageUrl: '', active: true };
const record = (movementId, extra = {}) => ({
  movementId, movementMasterId: 'UNLINKED-SYNTHETIC', quantity: '2', status: 'created', remark: '', stockCounted: false, isNewArrival: false,
  shopId: 'SHOP-A', shopName: 'First Shop', fromLocation: 'Home', toLocation: 'First Shop',
  productImageUrl: '/assets/movement-ai-uat/chair-red.png',
  createdAt: '2026-12-03T05:00:00Z', updatedAt: '2026-12-03T05:00:00Z', ...extra,
});
const records = [
  record('UNLINKED'),
  record('LINKED', {quantity: ''}),
  record('ARCHIVED'),
  record('UNAVAILABLE'),
  record('OTHER', {shopId: 'SHOP-B', shopName: 'Second Shop', toLocation: 'Second Shop'}),
];

async function verify(browser, width) {
  const context = await browser.newContext({
    viewport: {width, height: 820}, isMobile: width < 600, hasTouch: width < 600, serviceWorkers: 'block',
  });
  try {
    let linked = false;
    const unexpected = [], errors = [];
    await context.route('**/*', async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin === origin && method === 'GET') {
        if (url.pathname === detail) return route.fulfill({json: {records, packing: {
          UNLINKED: linked ? product : null, LINKED: product, ARCHIVED: {...product, active: false}, OTHER: product,
        }}});
        if (url.pathname === '/api/movements') return route.fulfill({json: {records: []}});
        if (!url.pathname.startsWith('/api/')) return route.continue();
      }
      unexpected.push(method + ' ' + url.pathname);
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    assert.equal((await page.goto(origin + path + '?shop=SHOP-A')).status(), 200);
    const filters = page.getByRole('group', {name: 'Filter movement items'});
    const all = filters.getByRole('button', {name: 'All items 4', exact: true});
    const unlinked = filters.getByRole('button', {name: 'Unlinked 1', exact: true});
    const needsQuantity = filters.getByRole('button', {name: 'Needs quantity 1', exact: true});
    const photos = page.getByRole('img', {name: /^Staff request photo for item/});
    await all.waitFor();
    assert.equal(await photos.count(), 4);
    await needsQuantity.click();
    assert.equal(await needsQuantity.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await photos.evaluateAll(images => images.map(img => img.alt)), ['Staff request photo for item 2']);

    const quantity = page.getByRole('textbox', {name: 'Quantity', exact: true});
    await quantity.fill('7');
    await page.getByText('Save or cancel edits to hide linked items.', {exact: true}).waitFor();
    assert.equal(await unlinked.isDisabled(), true);
    assert.equal(await quantity.inputValue(), '7');
    await page.getByRole('button', {name: 'Cancel', exact: true}).click();

    await unlinked.click();
    assert.equal(await unlinked.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await photos.evaluateAll(images => images.map(img => img.alt)), ['Staff request photo for item 1']);
    assert.equal(await page.getByRole('button', {name: 'Identify product', exact: true}).isVisible(), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByText('Second Shop · 1 item', {exact: true}).click();
    await page.getByText('No unlinked items in this shop', {exact: true}).waitFor();
    assert.equal(await filters.getByRole('button', {name: 'Unlinked 0', exact: true}).getAttribute('aria-pressed'), 'true');
    assert.equal(await photos.count(), 0);
    await page.getByRole('button', {name: 'Show all items', exact: true}).click();
    await photos.first().waitFor();

    await page.getByText('First Shop · 4 items', {exact: true}).click();
    await unlinked.click();
    linked = true;
    await page.getByRole('button', {name: /Refresh$/}).click();
    await page.getByText('No unlinked items in this shop', {exact: true}).waitFor();
    assert.equal(await filters.getByRole('button', {name: 'Unlinked 0', exact: true}).getAttribute('aria-pressed'), 'true');
    assert.equal(await photos.count(), 0);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log('PASS ' + width + 'px: shop-local unlinked count, filter, draft protection, and refresh.');
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({headless: true, executablePath: process.env.STOCK_CHROMIUM_EXECUTABLE});
  try {
    for (const width of [320, 390, 1280]) await verify(browser, width);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
