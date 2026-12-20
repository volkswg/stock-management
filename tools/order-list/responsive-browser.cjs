/* eslint-disable @typescript-eslint/no-require-imports -- Standalone browser smoke with synthetic orders. */
const { chromium, webkit } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const origin = `http://127.0.0.1:${process.env.STOCK_TEST_PORT || 3200}`;
const at = "2026-11-30T02:42:00Z";
const sampleNames = ["Lotus Home", "Siam Studio", "Riverwood Goods", "Bamboo House", "Olive Supply", "Mali Workshop"];
const items = n => [
  { id: String(n * 10 + 1), productCode: "TOTE-BAG", productLinked: true, movedToShop: true, deliveredQuantity: "2", imageUrl: "https://drive.google.com/file/d/ORDERS_DEMO_BAG/view" },
  { id: String(n * 10 + 2), productCode: "CERAMIC-VASE", productLinked: false, deliveredQuantity: "", imageUrl: "https://drive.google.com/file/d/ORDERS_DEMO_VASE/view" },
  { id: String(n * 10 + 3), productCode: "LINEN-NAPKIN", productLinked: true, deliveredQuantity: "4", imageUrl: "" },
  { id: String(n * 10 + 4), productCode: "TEA-CUP", productLinked: false, deliveredQuantity: "6", imageUrl: "" },
  { id: String(n * 10 + 5), productCode: "ORGANIZER", deliveredQuantity: "3", quoteQuantity: "", imageUrl: "" },
].map(item => ({ quoteQuantity: "4", ...item, createdAt: at }));
const data = Array.from({ length: 35 }, (_, n) => {
  const [a, b, ...withoutPhotos] = items(n);
  return {
    id: "SYNTHETIC-ORDER-" + n, seller: sampleNames[n - 20] || "Sample supplier " + (n + 1),
    status: ["complete", "waiting_for_total_price", "paid"][n % 3],
    shipmentId: n % 2 === 0 ? "SYNTHETIC-SHIPMENT" : null, totalPrice: n % 3 === 1 ? null : 2500 + n,
    createdAt: at, updatedAt: at, createdBy: "fixture", remark: "",
    productImages: n < 24 ? [a, b] : [], productsWithoutImages: n < 24 ? withoutPhotos : [],
  };
});
const svg = (id, size) => {
  const [width, height] = size === "w1600" ? [800, 1600] : id.endsWith("BAG") ? [320, 640] : [640, 320];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 66 66" preserveAspectRatio="none"><rect width="66" height="66" fill="#ebe2d1"/>` +
  (id.endsWith("BAG") ? '<path fill="#a97946" d="M20 27h25l4 25H16z"/><path fill="none" stroke="#77502d" stroke-width="2.5" d="M26 29v-8a6 6 0 0 1 12 0v8"/>' :
    '<path fill="#a98463" d="M28 13h10v9c0 4 9 8 9 19a15 15 0 1 1-30 0c0-11 9-15 9-19z"/>') + '</svg>';
};

async function checkNativeChevron(select) {
  const style = await select.evaluate(element => {
    const css = getComputedStyle(element);
    return { appearance: css.appearance, inset: css.backgroundPositionX,
      image: css.backgroundImage, padding: css.paddingInlineEnd };
  });
  assert.equal(style.appearance, "none");
  assert.match(style.inset, /^(right 14px|calc\(100% - 14px\))$/);
  assert.match(style.image, /data:image\/svg\+xml/);
  assert.equal(style.padding, "34px", "The selected text has a separate lane from the chevron");
}

async function verify(browser, width) {
  const desktop = width > 768;
  const context = await browser.newContext({
    viewport: { width, height: 900 }, isMobile: !desktop, hasTouch: !desktop,
    serviceWorkers: "block", timezoneId: "Asia/Bangkok",
  });
  // The credential-free build omits this script. Load the actual shipped
  // client helper so the synthetic count save uses the production edit protocol.
  await context.addInitScript({ path: require.resolve("../../public/stock-staging-operations.js") });
  const rows = structuredClone(data);
  const reads = [], writes = [], photos = [], photoSearches = [], unexpected = [], errors = [];
  const token = '"stock-row-v1-' + "b".repeat(64) + '"';
  const headers = { "content-type": "application/json", "x-stock-edit-protocol": "row-v1", "x-stock-revision": '"stock-v2-1"' };
  const scope = (order, item) => `/api/orders/${order.id}/items/${item.id}`;
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    if (url.origin === origin && method === "GET") {
      if (url.pathname === "/api/orders/photo-search") return route.fulfill({ json: { enabled: true } });
      if (url.pathname === "/api/orders") {
        const requested = Number(url.searchParams.get("page")), pageSize = Number(url.searchParams.get("pageSize"));
        const shipment = url.searchParams.get("shipmentLink"), query = url.searchParams.get("query");
        const deliveryStatus = url.searchParams.get("deliveryStatus");
        assert.equal(url.searchParams.get("includeProductLinkStatus"), "1");
        reads.push({ requested, pageSize, shipment, query, deliveryStatus });
        const selected = rows.filter(order => (shipment!=="linked" || Boolean(order.shipmentId)) &&
          (shipment!=="not-linked" || !order.shipmentId) && (!query || order.seller.toLowerCase().includes(query.toLowerCase())) &&
          (!deliveryStatus || [...order.productImages, ...order.productsWithoutImages].some(item =>
            (deliveryStatus!=='short' && item.deliveredQuantity==='') ||
            (deliveryStatus!=='not-counted' && Number(item.deliveredQuantity)>0 && Number(item.deliveredQuantity)<Number(item.quoteQuantity)))));
        const page = Math.min(requested, Math.max(1, Math.ceil(selected.length / pageSize)));
        const orders = selected.slice((page - 1) * pageSize, page * pageSize);
        const stockEditRows = orders.flatMap(order => [...order.productImages, ...order.productsWithoutImages].map(item => ({ scope: scope(order, item), token })));
        return route.fulfill({ headers, json: { orders, page, pageSize, total: selected.length, stockEditRows } });
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
    }
    if (method === "POST" && url.origin === origin && url.pathname === "/api/orders/photo-search") {
      photoSearches.push({ type: request.headers()["content-type"], header: request.postDataBuffer()?.subarray(0, 2).toString("hex") });
      return route.fulfill({ json: { orders: [], unavailablePhotos: 0 } });
    }
    if (method === "GET" && url.origin === "https://drive.google.com" && url.pathname === "/thumbnail" &&
        /^ORDERS_DEMO_(BAG|VASE)$/.test(url.searchParams.get("id")) && ["w640", "w1600"].includes(url.searchParams.get("sz"))) {
      const id = url.searchParams.get("id"), size = url.searchParams.get("sz");
      photos.push({id,size});
      if (id === "ORDERS_DEMO_VASE" && size === "w1600") return route.fulfill({status:403,body:"Synthetic preview blocked"});
      return route.fulfill({ contentType: "image/svg+xml", body: svg(id, size) });
    }
    if (method === "PATCH" && url.origin === origin && url.pathname === "/api/orders/SYNTHETIC-ORDER-20/items/202") {
      const body = request.postDataJSON();
      assert.deepEqual(body, { quantity: 5, quantityType: "delivered" });
      assert.equal(request.headers()["if-match"], token);
      assert.match(request.headers()["idempotency-key"], /^[0-9a-f-]{36}$/);
      writes.push(body);
      rows[20].productImages[1].deliveredQuantity = "5";
      return route.fulfill({ headers: { ...headers, "x-stock-revision": '"stock-v2-2"' },
        json: { item: { id: "202", quantity: "5", quantityType: "delivered", updatedAt: at }, stockEditRows: [{ scope: url.pathname, token }] } });
    }
    unexpected.push(method + " " + url.origin + url.pathname);
    return route.abort();
  });

  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.message));
    const top = page.getByRole("navigation", { name: "Orders pagination above list" });
    const bottom = page.getByRole("navigation", { name: "Orders pagination below list" });
    const cards = page.getByRole("region", { name: "Orders list" }).getByRole("article");
    const seller = cards.filter({ has: page.getByRole("link", { name: /Open order for Lotus Home/ }) });
    const size = page.locator("#orders-page-size");
    assert.equal((await page.goto(origin + "/orders?page=3")).status(), 200);
    await top.getByText("21–30 of 35 orders", { exact: true }).waitFor();
    await bottom.getByText("21–30 of 35 orders", { exact: true }).waitFor();
    await seller.waitFor();
    assert.equal(await cards.count(), 10);
    assert.equal(await page.getByRole("table").count(), 0, "Both layouts use the same cards");
    const photoButton = page.getByRole("button", { name: "Search by photo", exact: true });
    await photoButton.waitFor();
    // Ant animates its input padding when feature discovery adds the suffix.
    // Wait before measuring anything below the toolbar, since its height also moves.
    await page.waitForFunction(() => {
      const button = document.querySelector('button[aria-label="Search by photo"]');
      const wrapper = button?.closest(".ant-input-affix-wrapper");
      return wrapper && getComputedStyle(wrapper).paddingInlineEnd === "0px" &&
        getComputedStyle(wrapper).paddingBlockEnd === "0px";
    });
    const first = await cards.nth(0).boundingBox(), second = await cards.nth(1).boundingBox();
    if (width >= 1024) {
      assert.equal(first.y, second.y);
      assert.ok(first.x < second.x);
    } else {
      assert.equal(first.x, second.x);
      assert.ok(first.y < second.y);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await size.waitFor({ state: "visible" });
    await checkNativeChevron(size);
    const pageSizeNumbersFit = await size.evaluate(select => {
      const css = getComputedStyle(select), context = document.createElement("canvas").getContext("2d");
      context.font = css.font;
      const widestNumber = Math.max(...Array.from(select.options, option => context.measureText(option.text).width));
      return select.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd) >= widestNumber - 1;
    });
    assert.ok(pageSizeNumbersFit, "The page-size control still fits its three-digit option");
    const buttonLayout = await photoButton.evaluate(button => {
      const box = button.getBoundingClientRect();
      const wrapper = button.closest(".ant-input-affix-wrapper");
      return {
        width: box.width, height: box.height, endGap: wrapper ? wrapper.getBoundingClientRect().right - box.right : Infinity,
        inputPresent: !!wrapper?.querySelector('input[aria-label="Search orders"]'),
        separator: getComputedStyle(button, "::before").borderInlineStartWidth,
        iconPresent: !!button.querySelector('svg[aria-hidden="true"]'),
        text: button.textContent.trim(),
      };
    });
    assert.ok(buttonLayout.width >= 44 && buttonLayout.height >= 44, "Photo search keeps a 44px tap target");
    assert.ok(buttonLayout.endGap >= 0 && buttonLayout.endGap <= 2, "Photo search is inside the trailing edge of the field");
    assert.equal(buttonLayout.inputPresent, true);
    assert.equal(buttonLayout.separator, "1px");
    assert.equal(buttonLayout.iconPresent, true);
    assert.equal(buttonLayout.text, "");
    if (desktop) for (const name of ["Filter orders by shipment link", "Filter orders by delivery count"]) {
      const gap = await page.getByRole("combobox", { name }).evaluate(input => {
        const select = input.closest(".ant-select");
        return select.getBoundingClientRect().right - select.querySelector(".ant-select-suffix").getBoundingClientRect().right;
      });
      assert.ok(gap >= 14 && gap <= 16, `${name} chevron inset: ${gap}`);
    }
    const divider = await size.evaluate(select => {
      const settings = select.closest("label").parentElement;
      const tabNav = document.querySelector(".ant-tabs-nav");
      const indicator = tabNav.querySelector(".ant-tabs-ink-bar");
      return {
        settingsBorder: getComputedStyle(settings).borderTopWidth,
        tabDivider: getComputedStyle(tabNav, "::before").borderBottomWidth,
        underlineColor: getComputedStyle(indicator).backgroundColor,
      };
    });
    assert.deepEqual(divider, { settingsBorder: "0px", tabDivider: "1px", underlineColor: "rgb(21, 115, 71)" },
      `Orders keeps one divider and the green tab underline at ${width}px`);
    if (browser.browserType().name() === "chromium") assert.ok((await size.boundingBox()).height >= 44);
    const orderLink = seller.getByRole("link", { name: /Open order for Lotus Home/ });
    assert.equal(await orderLink.getAttribute("href"), "/orders/SYNTHETIC-ORDER-20");
    assert.doesNotMatch(await seller.innerText(), /SYNTHETIC-ORDER/);
    const products = seller.getByRole("list", { name: "Products for Lotus Home" });
    const toggle = seller.getByRole("button", { name: /Products · 5/ });
    assert.equal(await products.locator("li").count(), 5);
    assert.match(await toggle.innerText(), /4 \/ 5 counted/);
    for (const [name, label] of [
      [/TOTE-BAG, short, delivered 2 of 4 quoted/, "Short"],
      [/CERAMIC-VASE, not counted/, "Not counted"],
      [/LINEN-NAPKIN, matched, delivered 4 of 4 quoted/, "Matched"],
      [/TEA-CUP, extra, delivered 6 of 4 quoted/, "Extra"],
      [/ORGANIZER, counted, delivered 3/, "Counted"],
    ]) await products.getByRole("button", { name }).getByText(label, { exact: true }).waitFor();
    assert.match(await products.locator("li").last().innerText(), /No photo/);
    for (const [name, status] of [
      [/TOTE-BAG, short/, "Product linked"],
      [/CERAMIC-VASE, not counted/, "Product not linked"],
      [/LINEN-NAPKIN, matched/, "Product linked"],
      [/TEA-CUP, extra/, "Product not linked"],
      [/ORGANIZER, counted/, "Product link unknown"],
    ]) await products.getByRole("button", { name }).getByText(status, { exact: true }).waitFor();
    const movedBadge = products.getByRole("button", { name: /TOTE-BAG, short.*moved to shop/i })
      .getByText("Moved to shop", { exact: true });
    await movedBadge.waitFor();
    assert.equal(await products.getByText("Moved to shop", { exact: true }).count(), 1);
    const badgeBounds = await movedBadge.evaluate(badge => {
      const pill = badge.getBoundingClientRect();
      const tile = badge.closest("li").getBoundingClientRect();
      return { pillLeft: pill.left, pillRight: pill.right, tileLeft: tile.left, tileRight: tile.right };
    });
    assert.ok(badgeBounds.pillLeft >= badgeBounds.tileLeft && badgeBounds.pillRight <= badgeBounds.tileRight);
    assert.doesNotMatch(await products.innerText(), /Delivered (?:\d|—)/i);
    const bagPhoto = products.getByRole("button", { name:"Preview photo for TOTE-BAG",exact:true });
    await bagPhoto.locator("img").evaluate(img => img.decode());
    assert.match(await bagPhoto.locator("img").getAttribute("src"), /\/thumbnail\?id=ORDERS_DEMO_BAG&sz=w640$/);
    assert.equal(await bagPhoto.locator("img").getAttribute("loading"),"lazy");
    const vasePhoto = products.getByRole("button", { name:"Preview photo for CERAMIC-VASE",exact:true });
    for (const [photo, orientation] of [[bagPhoto, "portrait"], [vasePhoto, "landscape"]]) {
      await photo.locator("img").evaluate(img => img.decode());
      const boxes = await photo.evaluate(button => {
        const image = button.querySelector("img");
        const card = button.closest("li");
        return {
          frame: button.getBoundingClientRect().toJSON(), photo: image.getBoundingClientRect().toJSON(),
          card: card.getBoundingClientRect().toJSON(), editor: card.lastElementChild.getBoundingClientRect().toJSON(),
          fit: getComputedStyle(image).objectFit, position: getComputedStyle(image).objectPosition,
          ratio: image.naturalWidth / image.naturalHeight,
        };
      });
      const { frame, photo: image, card, editor, fit, position, ratio } = boxes;
      const label = `${orientation} thumbnail at ${width}px in ${browser.browserType().name()}`;
      assert.equal(ratio, orientation === "portrait" ? .5 : 2);
      assert.ok(frame.width >= (width === 320 ? 120 : 145) && Math.abs(frame.width - frame.height) <= 1,
        `${label} has a large square frame: ${JSON.stringify(frame)}`);
      assert.ok(image.left >= frame.left - 1 && image.right <= frame.right + 1 &&
        image.top >= frame.top - 1 && image.bottom <= frame.bottom + 1,
        `${label} stays inside its frame: ${JSON.stringify(boxes)}`);
      assert.ok(Math.abs(image.width - frame.width) <= 1 && Math.abs(image.height - frame.height) <= 1,
        `${label} fills the square frame: ${JSON.stringify(boxes)}`);
      assert.ok(editor.top >= frame.bottom - 1 && editor.height >= 44 && editor.bottom <= card.bottom + 1,
        `${label} leaves the delivery control visible below it: ${JSON.stringify(boxes)}`);
      assert.equal(fit, "cover", `${label} is cropped without stretching`);
      assert.equal(position, "50% 50%", `${label} is centered`);
    }
    assert.ok(photos.every(({size})=>size==="w640"),"Large previews are not fetched while browsing the list");
    assert.equal(await products.getByRole("button",{name:"Preview photo for LINEN-NAPKIN",exact:true}).count(),0);
    if (process.env.STOCK_ORDERS_SCREENSHOT_DIR && [390, 1280].includes(width)) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(process.env.STOCK_ORDERS_SCREENSHOT_DIR, `orders-${width}.png`), animations: "disabled" });
    }
    if (desktop) { await bagPhoto.focus(); await bagPhoto.press("Enter"); }
    else await bagPhoto.locator("img").tap();
    const preview = page.getByRole("dialog",{name:"TOTE-BAG photo preview",exact:true});
    const large = preview.getByRole("img",{name:"TOTE-BAG product photo",exact:true});
    await large.evaluate(img=>img.decode());
    const minPreviewWidth = Math.min(width, 1100) * .87;
    // Read the rectangle in the same frame as the size check, outside the opening zoom.
    const photoBox = await (await page.waitForFunction(minimum=>{
      const image=document.querySelector('img[alt="TOTE-BAG product photo"]');
      if (!image || image.closest('.ant-zoom')) return false;
      const {width,height}=image.getBoundingClientRect();
      return width>=minimum && {width,height};
    }, minPreviewWidth, {timeout:5000})).jsonValue();
    assert.ok(photoBox.width >= minPreviewWidth && Math.min(photoBox.width, photoBox.height) >= 240 && photoBox.height <= 721,
      `Expanded photo fills the viewer without clipping at ${width}px: ${JSON.stringify(photoBox)}`);
    assert.deepEqual(await large.evaluate(img => [img.naturalWidth / img.naturalHeight, getComputedStyle(img).objectFit]),
      [.5, "contain"], "The opened portrait photo is shown whole, without the thumbnail crop");
    assert.match(await large.getAttribute("src"), /\/thumbnail\?id=ORDERS_DEMO_BAG&sz=w1600$/);
    assert.equal(await preview.getByRole("spinbutton").count(),0);
    assert.equal(await preview.getByRole("link",{name:"Open in Drive"}).getAttribute("href"),data[20].productImages[0].imageUrl);
    await page.keyboard.press("Escape");
    await preview.waitFor({state:"hidden"});
    if (desktop) await page.waitForFunction(()=>document.activeElement?.getAttribute("aria-label")==="Preview photo for TOTE-BAG");
    const countButton = products.getByRole("button",{name:/TOTE-BAG, short.*Edit delivery count/});
    await countButton.click();
    const countEditor = page.getByRole("dialog",{name:"TOTE-BAG delivery count",exact:true});
    await countEditor.getByRole("spinbutton",{name:"Delivered quantity"}).waitFor();
    await countEditor.getByRole("button",{name:"Cancel",exact:true}).click();
    await countEditor.waitFor({state:"hidden"});
    await vasePhoto.click();
    const blockedPreview=page.getByRole("dialog",{name:"CERAMIC-VASE photo preview",exact:true});
    await blockedPreview.getByText("Photo preview unavailable.",{exact:true}).waitFor();
    await blockedPreview.getByRole("link",{name:"Open in Drive"}).waitFor();
    await blockedPreview.getByRole("button",{name:"Close",exact:true}).click();
    await blockedPreview.waitFor({state:"hidden"});
    assert.deepEqual(writes,[],"Photo previews and cancelling the editor never change the order");

    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await page.getByRole("button", { name: "Collapse all", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: /Products · 5/ }).filter({ visible: true }).count(), 4);
    assert.equal(await page.getByRole("region", { name: "Orders list" }).getByRole("list").count(), 0);
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    assert.equal(await products.locator("li").count(), 5);
    if (desktop && width === 1280) {
      const beforeCount = reads.length;
      await products.getByRole("button", { name: /CERAMIC-VASE, not counted/ }).click();
      const editor = page.getByRole("dialog", { name: "CERAMIC-VASE delivery count" });
      await editor.getByRole("spinbutton", { name: "Delivered quantity" }).fill("5");
      await editor.getByRole("button", { name: "Save count", exact: true }).click();
      await editor.waitFor({ state: "hidden" });
      await products.getByRole("button", { name: /CERAMIC-VASE, extra, delivered 5 of 4 quoted/ }).getByText("Extra", { exact: true }).waitFor();
      await products.getByRole("button", { name: /CERAMIC-VASE, extra/ }).getByText("Product not linked", { exact: true }).waitFor();
      assert.match(await toggle.innerText(), /5 \/ 5 counted/);
      assert.equal(reads.length, beforeCount, "Saving a count updates that card without a second list request");
      assert.equal(writes.length, 1);
    }
    if (desktop) await bottom.locator('.ant-pagination-item[title="4"]').click();
    else await bottom.getByRole("button", { name: "Next page", exact: true }).click();
    await top.getByText("31–35 of 35 orders", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("page"), "4");
    assert.deepEqual(reads.slice(0, 2).map(read => read.requested), [3, 4]);
    await size.selectOption("20");
    await top.getByText("1–20 of 35 orders", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("pageSize"), "20");
    await page.reload();
    await top.getByText("1–20 of 35 orders", { exact: true }).waitFor();
    assert.equal(await size.inputValue(), "20");

    if (width === 390 || width === 1280) {
      await page.goto(origin + "/orders?page=3");
      await top.getByText("21–30 of 35 orders", { exact: true }).waitFor();
      const pick = async (value, label) => {
        const requested = page.waitForRequest(req => {
          const url = new URL(req.url());
          return url.pathname === "/api/orders" && url.searchParams.get("deliveryStatus") === value;
        });
        if (desktop) {
          await page.getByRole("combobox", { name: "Filter orders by delivery count" }).click();
          await page.locator('.ant-select-item-option').filter({hasText:new RegExp(`^${label}$`)}).click();
        } else {
          await page.getByRole("button", { name: /^Filters/ }).click();
          const dialog = page.getByRole("dialog", {name:"Filter orders"});
          await checkNativeChevron(dialog.getByRole("combobox", { name: "Filter orders by shipment link" }));
          await checkNativeChevron(dialog.getByRole("combobox", { name: "Filter orders by delivery count" }));
          await dialog.getByRole("combobox", {name:"Filter orders by delivery count"}).selectOption(value);
          await dialog.getByRole("button", {name:"Apply",exact:true}).click();
        }
        await requested;
      };
      await pick("short", "Short");
      await top.getByText("1–10 of 24 orders", { exact: true }).waitFor();
      assert.equal(reads.at(-1).requested,1);
      assert.equal(reads.at(-1).deliveryStatus,"short");
      assert.equal(new URL(page.url()).searchParams.get("deliveryStatus"),"short");
      await pick("not-counted", "Not counted");
      const matched = desktop ? "1–10 of 23 orders" : "1–10 of 24 orders";
      await top.getByText(matched, {exact:true}).waitFor();
      assert.equal(reads.at(-1).deliveryStatus,"not-counted");
      await page.reload();
      await top.getByText(matched, {exact:true}).waitFor();
      assert.equal(reads.at(-1).deliveryStatus,"not-counted");
      await pick("not-counted-or-short", "Not counted or short");
      await top.getByText("1–10 of 24 orders", {exact:true}).waitFor();
      assert.equal(reads.at(-1).deliveryStatus,"not-counted-or-short");

      const search = page.getByRole("textbox", { name: "Search orders" });
      await search.fill("Sample");
      const clearText = page.locator(".ant-input-suffix .ant-input-clear-icon:not(.ant-input-clear-icon-hidden)");
      await clearText.click();
      assert.equal(await search.inputValue(), "");
      const testPhoto = Buffer.from(await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 8;
        return canvas.toDataURL("image/png").split(",")[1];
      }), "base64");
      if (desktop) {
        await photoButton.focus();
        assert.equal(await photoButton.evaluate(button => button === document.activeElement), true);
      }
      const [file] = await Promise.all([page.waitForEvent("filechooser"),
        desktop ? page.keyboard.press("Enter") : photoButton.tap()]);
      await file.setFiles({ name: "sample.png", mimeType: "image/png", buffer: testPhoto });
      const results = page.getByRole("region", { name: "Orders matching the uploaded photo" });
      await results.getByText("No order item matched this photo.", { exact: true }).waitFor();
      await results.getByRole("img", { name: "Uploaded product" }).waitFor();
      assert.deepEqual(photoSearches.map(request => request.type), ["image/jpeg"]);
      // Playwright's WebKit routing does not expose Blob request bytes.
      if (browser.browserType().name() === "chromium") assert.equal(photoSearches[0].header, "ffd8");
      assert.equal(await search.isDisabled(), true);
      assert.equal(await photoButton.isEnabled(), true);
      await results.getByRole("button", { name: "Clear photo" }).click();
      await results.waitFor({ state: "hidden" });
      assert.equal(await search.isEnabled(), true);
    }

    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log(`PASS ${browser.browserType().name()} ${width}px Orders photo search, previews, delivery controls, filters and pagination`);
  } finally {
    await context.close();
  }
}
async function verifyDropdownButtons(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 },
    isMobile: true, hasTouch: true, serviceWorkers: "block" });
  const unexpected = [];
  await context.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === "GET" && url.origin === origin) {
      if (url.pathname === "/api/expenses") return route.fulfill({ json: { ok: true, expenses: [] } });
      if (url.pathname === "/api/expenses/masters/shops") {
        return route.fulfill({ json: { ok: true, records: [], accounts: [{ id: "SYNTHETIC-POS", shopName: "Test POS account" }] } });
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
    }
    unexpected.push(request.method() + " " + url.pathname);
    return route.abort();
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(origin + "/expenses");
    const manage = page.getByRole("button", { name: /^Manage\b/ });
    await manage.waitFor();
    const gap = await manage.evaluate(button =>
      button.getBoundingClientRect().right - button.querySelector(".anticon-down").getBoundingClientRect().right);
    assert.ok(gap >= 14 && gap <= 16, `Manage menu chevron inset: ${gap}`);
    await manage.click();
    await page.getByRole("menuitem", { name: "Shop master", exact: true }).waitFor();

    await page.goto(origin + "/expenses/shops");
    await page.getByRole("button", { name: "Add shop", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add shop", exact: true });
    const combo = dialog.getByRole("combobox", { name: "Loyverse account (optional)", exact: true });
    await combo.focus();
    await combo.press("ArrowDown");
    await combo.press("Enter");
    await dialog.locator(".ant-select-content").filter({ hasText: "Test POS account" }).waitFor();
    const clear = dialog.locator(".ant-select-clear");
    assert.equal(await clear.evaluate(icon => getComputedStyle(icon).insetInlineEnd), "14px");
    await clear.click();
    await dialog.getByText("No mapping", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(unexpected, []);
    console.log(`PASS ${browser.browserType().name()} shared Manage dropdown and keyboard/clear selection`);
  } finally { await context.close(); }
}

(async () => {
  const engine = process.env.STOCK_ORDERS_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch({ executablePath: engine === chromium ? process.env.STOCK_CHROMIUM_EXECUTABLE : undefined, headless: true });
  try {
    for (const width of [320, 390, 820, 1280]) await verify(browser, width);
    await verifyDropdownButtons(browser);
  }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
