/* eslint-disable @typescript-eslint/no-require-imports -- Synthetic localhost browser→API→PostgreSQL acceptance. */
const { chromium } = require('playwright'), assert = require('node:assert/strict'), fs = require('node:fs'), { execFileSync } = require('node:child_process');
const state = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), url = new URL(state.url), out = process.argv[3];
assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.pathname, '/orders/UAT-PRODUCT-ORDER'); assert.equal(state.syntheticOnly, true);
const socket = 'unix:///Users/volk/.colima/sm-recovery-20261109-01/docker.sock';
function seedQuantity(id, quantity) {
  assert.match(id, /^[1-9][0-9]*$/); assert.ok([6, 8, 10].includes(quantity));
  const inspect = JSON.parse(execFileSync('/opt/homebrew/bin/docker', ['--host=' + socket, 'inspect', state.container], { encoding: 'utf8' }))[0];
  assert.match(inspect.Name, /^\/stock-product-uat-/); assert.equal(inspect.Config.Image, 'postgres:17.7'); assert.ok(!inspect.HostConfig.Binds);
  execFileSync('/opt/homebrew/bin/docker', ['--host=' + socket, 'exec', '-i', state.container, 'psql', '-XqAt', '-U', 'postgres', '-d', 'uat_browser', '-v', 'ON_ERROR_STOP=1'], { input: `UPDATE stock_operational.order_items SET "deliveredQuantity"=${quantity} WHERE id=${id} AND "orderId"='UAT-PRODUCT-ORDER';`, encoding: 'utf8' });
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.STOCK_CHROMIUM_EXECUTABLE, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), errors = [], foreign = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => { if (new URL(route.request().url()).origin === url.origin) return route.continue(); foreign.push(new URL(route.request().url()).origin); return route.abort(); });
    await page.goto(url.href);
    // Existing catalogue creation/linking has its own UI campaign. Prepare this
    // receipt's product through that actual API; all quantities are synthetic.
    const setup = await page.evaluate(async () => {
      const order = await (await fetch('/api/orders/UAT-PRODUCT-ORDER')).json(), id = order.order.productImages[0].id;
      const current = (await (await fetch('/api/orders/UAT-PRODUCT-ORDER/items/' + id + '/product')).json()).item;
      const response = await fetch('/api/orders/UAT-PRODUCT-ORDER/items/' + id + '/product', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-stock-edit-protocol': 'row-v1', 'Idempotency-Key': 'product:' + crypto.randomUUID() }, body: JSON.stringify({ mode: 'create', expectedRevision: current.revision, product: { productCode: 'WEB-RECEIVING', productName: 'Browser receiving chair', variant: 'Blue' }, useItemImage: true, confirmSimilar: false }) });
      if (!response.ok) throw Error('Synthetic product setup failed: ' + response.status);
      return { id, productId: (await response.json()).item.product.id };
    });
    seedQuantity(setup.id, 8); await page.reload();
    const readStock = () => page.evaluate(async id => { const response = await fetch('/api/products/' + id + '/stock'); if (!response.ok) throw Error('Stock read failed'); return response.json(); }, setup.productId);
    const dialog = page.getByRole('dialog', { name: 'Reconcile received stock', exact: true });
    const open = async () => { await page.getByRole('button', { name: 'Reconcile received stock', exact: true }).click(); await dialog.getByRole('row').filter({ hasText: 'Browser receiving chair' }).waitFor(); };
    const choose = async () => { await dialog.getByRole('combobox', { name: 'Receiving location', exact: true }).click(); await page.locator('.ant-select-item-option').filter({ hasText: 'Browser warehouse · warehouse' }).click(); };
    const select = () => dialog.getByRole('row').filter({ hasText: 'Browser receiving chair' }).getByRole('checkbox').check();
    await open(); await dialog.getByRole('button', { name: 'Add receiving location', exact: true }).click();
    await dialog.getByLabel('Location name', { exact: true }).fill('Browser warehouse'); await dialog.getByRole('button', { name: 'Create receiving location', exact: true }).click();
    await dialog.getByText('Browser warehouse · warehouse', { exact: true }).waitFor(); await select();
    let lost;
    await page.route('**/api/orders/UAT-PRODUCT-ORDER/receiving', async route => {
      if (route.request().method() !== 'POST' || lost) return route.continue();
      const response = await route.fetch(); assert.equal(response.status(), 200); lost = { key: route.request().headers()['idempotency-key'], body: route.request().postData() }; await route.abort('failed');
    });
    await dialog.getByRole('button', { name: 'Confirm received quantities', exact: true }).click(); await dialog.getByRole('button', { name: 'Retry saved receiving request', exact: true }).waitFor(); assert.equal((await readStock()).balances[0].quantity, '8');
    await page.reload(); await page.getByRole('button', { name: 'Reconcile received stock', exact: true }).click();
    await dialog.getByRole('button', { name: 'Retry saved receiving request', exact: true }).waitFor();
    const replay = page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/receiving'));
    await dialog.getByRole('button', { name: 'Retry saved receiving request', exact: true }).click(); const retried = await replay; assert.equal(retried.headers()['idempotency-key'], lost.key); assert.equal(retried.postData(), lost.body);
    await dialog.getByRole('combobox', { name: 'Receiving location', exact: true }).waitFor(); assert.equal((await readStock()).history.length, 1);
    await page.unroute('**/api/orders/UAT-PRODUCT-ORDER/receiving');
    await choose(); await select(); const noop = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/receiving'));
    await dialog.getByRole('button', { name: 'Confirm received quantities', exact: true }).click(); assert.equal((await (await noop).json()).result.changedItems, 0); await dialog.getByText('These quantities were already confirmed. No stock was added.', { exact: true }).waitFor();
    for (const [quantity, expected] of [[10, '10'], [6, '6']]) {
      seedQuantity(setup.id, quantity); await page.reload(); await open(); await choose(); await select();
      if (quantity === 6) { assert.equal(await dialog.getByRole('button', { name: 'Confirm received quantities', exact: true }).isDisabled(), true); await dialog.getByLabel('Receiving note', { exact: true }).fill('Recounted six'); }
      const saved = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/receiving'));
      await dialog.getByRole('button', { name: 'Confirm received quantities', exact: true }).click(); assert.equal((await saved).status(), 200); await dialog.getByText('Confirmed stock changes for 1 item(s).', { exact: true }).waitFor(); assert.equal((await readStock()).balances[0].quantity, expected);
    }
    await dialog.getByRole('combobox', { name: 'Receiving operation', exact: true }).click(); await page.locator('.ant-select-item-option').filter({ hasText: 'Reverse previously confirmed receipts' }).click(); await select();
    await dialog.getByLabel('Receiving note', { exact: true }).fill('Receipt reversed in synthetic UAT'); const reversed = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/receiving'));
    await dialog.getByRole('button', { name: 'Confirm reversal', exact: true }).click(); assert.equal((await reversed).status(), 200); await dialog.getByText('Confirmed stock changes for 1 item(s).', { exact: true }).waitFor();
    const result = await readStock(); assert.equal(result.balances[0].quantity, '0'); assert.deepEqual(result.history.map(e => e.delta), ['-6', '-4', '2', '8']);
    await page.goto(url.origin + '/products'); await page.getByRole('link', { name: 'View received stock: Browser receiving chair', exact: true }).click();
    await page.getByRole('heading', { name: 'Browser receiving chair', exact: true }).waitFor(); await page.getByText('Total confirmed received: 0', { exact: true }).waitFor(); assert.equal(await page.getByRole('dialog').count(), 0); await page.reload(); await page.getByText('Total confirmed received: 0', { exact: true }).waitFor();
    await page.screenshot({ path: out + '/receiving-stock-desktop.private.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: out + '/receiving-stock-mobile.private.png', fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []); assert.deepEqual(foreign, []);
    console.log(JSON.stringify({ pass: true, browserApiPostgres: true, explicitConfirmation: true, receivedEightThenTen: true, duplicateConfirmationNoop: true, lostResponseReloadSameKeyReplay: true, correctionAndReversalHistory: true, productMasterLocationsAndHistory: true, desktopAndMobile: true, pageErrors: 0, externalRequests: 0 }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
