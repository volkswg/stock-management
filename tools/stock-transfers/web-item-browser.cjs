/* eslint-disable @typescript-eslint/no-require-imports -- Standalone local browser smoke with synthetic responses. */
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');

const origin = 'http://127.0.0.1:' + (process.env.STOCK_TEST_PORT || '3219');
const master = 'WEB-MOVEMENT-TEST', shop = 'TEST-SHOP';
const pagePath = '/movements/' + master, details = '/api' + pagePath, items = details + '/items';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAAEUlEQVR4nGPQzbtEEDGMKgIA6VqI4fKLcHAAAAAASUVORK5CYII=', 'base64');
const other = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAAEUlEQVR4nGNYqOJDEDGMKgIAU/1mYVopJa4AAAAASUVORK5CYII=', 'base64');
const photo = { name: 'synthetic.png', mimeType: 'image/png', buffer: png };

async function paste(field, { name = 'clipboard.png', mime = 'image/png', bytes = png, text = '', itemOnly = false } = {}) {
  await field.focus();
  await field.evaluate((input, { name, mime, data, text, itemOnly }) => {
    const clipboard = new DataTransfer();
    if (data) clipboard.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name, { type: mime }));
    if (text) clipboard.setData('text/plain', text);
    if (itemOnly) Object.defineProperty(clipboard, 'files', { value: [] });
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, { name, mime, data: bytes?.toString('base64'), text, itemOnly });
}

async function verify(browser, width, savedBeforeDisconnect) {
  const fromClipboard = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: 800 }, isMobile: width < 600, hasTouch: width < 600, serviceWorkers: 'block',
  });
  await context.addInitScript(path => {
    const fetchRequest = window.fetch.bind(window);
    window.syntheticMovementUploads = [];
    window.fetch = async (input, init) => {
      if (input === path && init?.method === 'POST' && init.body instanceof FormData) {
        const file = init.body.get('photo');
        window.syntheticMovementUploads.push({
          name: file.name, type: file.type, bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
        });
      }
      return fetchRequest(input, init);
    };
  }, items);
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
      const name = fromClipboard ? 'pasted-photo.png' : photo.name;
      assert.ok(request.postDataBuffer().includes(Buffer.from(`filename="${name}"`)));
      assert.deepEqual(await page.evaluate(() => window.syntheticMovementUploads.at(-1)),
        { name, type: photo.mimeType, bytes: [...png] });
      // WebKit's intercepted multipart body is surfaced as text by Playwright.
      if (browser.browserType().name() === 'chromium') assert.ok(request.postDataBuffer().includes(png));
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
    const photoInput = () => dialog.locator('input[type="file"]');
    const pasteField = () => dialog.getByRole('textbox', { name: 'Paste a product photo' });
    const preview = () => dialog.getByRole('img', { name: 'Selected product photo' });
    const checkPreview = async () => {
      await preview().waitFor();
      return await preview().evaluate(async image => {
        await image.decode();
        if (image.naturalWidth !== 12 || image.naturalHeight !== 8) throw new Error('The selected photo did not decode');
        return image.currentSrc;
      });
    };
    if (fromClipboard) {
      await paste(pasteField(), { bytes: null, text: 'https://example.invalid/photo.png' });
      await dialog.getByText('Copy the photo itself', { exact: false }).waitFor();
      assert.equal(await preview().count(), 0);
      assert.equal(await dialog.getByRole('button', { name: 'Upload and add item' }).isDisabled(), true);
      await paste(pasteField(), { itemOnly: true });
      const first = await checkPreview();
      assert.match(first, /^blob:/);
      await paste(pasteField(), { name: 'unsupported.gif', mime: 'image/gif' });
      await dialog.getByText('Select a JPEG, PNG or WebP photo.', { exact: true }).waitFor();
      assert.equal(await checkPreview(), first);
      await paste(pasteField(), { bytes: Buffer.alloc(4_000_001) });
      await dialog.getByText('The photo must be 4 MB or smaller.', { exact: true }).waitFor();
      assert.equal(await checkPreview(), first);
      await dialog.getByRole('button', { name: 'Remove photo' }).click();
      await preview().waitFor({ state: 'hidden' });
      assert.equal(await dialog.getByRole('button', { name: 'Upload and add item' }).isDisabled(), true);
      assert.equal(await page.evaluate(url => fetch(url).then(() => false, () => true), first), true, 'Removed preview URL is revoked');
      await paste(pasteField());
      assert.notEqual(await checkPreview(), first);
    } else {
      await paste(pasteField(), { bytes: other });
      const pasted = await checkPreview();
      await photoInput().setInputFiles(photo);
      assert.match(await checkPreview(), /^blob:/);
      assert.notEqual(await checkPreview(), pasted, 'Choosing a file replaces the pasted preview');
    }
    assert.equal(posts.length, 0, 'Selecting or pasting a photo only previews it');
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
      await paste(pasteField(), { bytes: other });
      await dialog.getByRole('button', { name: 'Check and retry same photo' }).click();
      await dialog.getByText('Reselect the same original photo and shop to check the pending item.').waitFor();
      assert.equal(posts.length, 1);
      await paste(pasteField(), { name: 'renamed-by-clipboard.png' });
      await checkPreview();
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
  const engine = process.env.STOCK_MOVEMENT_PHOTO_BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({ executablePath: engine === chromium ? process.env.STOCK_CHROMIUM_EXECUTABLE : undefined, headless: true });
  try {
    await verify(browser, 390, false);
    await verify(browser, 1280, true);
    console.log(`${engine.name()}: clipboard preview, validation, mobile retry and desktop file-picker reconciliation passed.`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
