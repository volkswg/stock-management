/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright with synthetic API fixtures only. */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const origin = `http://127.0.0.1:${process.env.STOCK_TEST_PORT || 3199}`;
const movementIds = ["SAMPLE-NEW", "SAMPLE-MID", "SAMPLE-OLD"];
const masters = movementIds.map((id, i) => ({
  id, packingDate: `2026-11-${30 - i}T16:00:00.000Z`, itemCount: 1, totalQuantity: "2",
  status: "created", shopQuantities: { "Test Shop": 2 }, sourceLocations: ["Home"],
}));
const fixture = id => ({
  movementId: id + "-ITEM", movementMasterId: id, quantity: "2", status: "created", remark: "",
  shopId: "SHOP", shopName: "Test Shop", fromLocation: "Home", toLocation: "Test Shop",
  productImageUrl: "/assets/movement-image-placeholder.svg", createdAt: "2026-12-01T07:00:00Z",
  updatedAt: "2026-12-01T07:00:00Z", stockCounted: false, isNewArrival: false,
});
const scope = "fromDate=2026-11-28&toDate=2026-11-30";
const month = "fromDate=2026-11-01&toDate=2026-11-30";

async function verify(browser, width, direct) {
  const context = await browser.newContext({
    viewport: { width, height: 844 }, isMobile: width < 600, hasTouch: width < 600, serviceWorkers: "block",
  });
  const unexpected = [], listing = [], dates = [], errors = [];
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && request.method() === "GET") {
      if (url.pathname === "/api/movements") {
        listing.push(url.searchParams.toString());
        return route.fulfill({ json: { records: [masters[1], masters[2], masters[0]] } });
      }
      const id = url.pathname.replace(/^\/api\/movements\//, "");
      const master = masters.find(row => row.id === id);
      if (master) {
        const includePackingDate = url.searchParams.has("includePackingDate");
        dates.push(includePackingDate);
        return route.fulfill({ json: { records: [fixture(id)], ...(includePackingDate ? { packingDate: master.packingDate } : {}) } });
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
    }
    unexpected.push(request.method() + " " + url.pathname);
    return route.abort();
  });
  try {
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(13000);
    const nav = page.getByRole("navigation", { name: "Browse movements" });
    const prev = nav.getByRole("button", { name: "Previous movement" });
    const next = nav.getByRole("button", { name: "Next movement" });
    const packed = page.getByRole("checkbox", { name: "Packed" });
    const start = direct ? "/movements/SAMPLE-MID" : "/movements?" + scope;
    assert.equal((await page.goto(origin + start)).status(), 200);
    if (!direct) {
      if (width >= 600) await page.getByText("List", { exact: true }).click();
      await page.getByRole("link", { name: "View movement SAMPLE-MID" }).click();
    }
    await nav.getByText("2 of 3", { exact: true }).waitFor();
    await packed.waitFor();
    assert.equal(await prev.isDisabled(), false);
    assert.equal(await next.isDisabled(), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.ok((await next.boundingBox()).height >= 44);
    await packed.check();

    await page.getByRole("button", { name: "More actions for item 1" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    await page.getByRole("textbox", { name: "Breakdown / note" }).fill("unsaved change");
    await nav.getByText("Save or cancel edits to browse other movements.").waitFor();
    assert.equal(await next.isDisabled(), true);
    assert.equal(await prev.isDisabled(), true);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await nav.getByText("Save or cancel edits to browse other movements.").waitFor({ state: "hidden" });

    await next.click();
    await nav.getByText("3 of 3", { exact: true }).waitFor();
    await packed.waitFor();
    assert.equal(await packed.isChecked(), false, "Packing state must not carry across movements");
    assert.equal(await next.isDisabled(), true);
    const expectedScope = direct ? month : scope;
    const oldest = new URL(page.url());
    assert.equal(oldest.pathname, "/movements/SAMPLE-OLD");
    assert.equal(oldest.searchParams.get("shop"), "SHOP");
    assert.ok(oldest.search.startsWith("?" + expectedScope));
    await prev.click();
    await nav.getByText("2 of 3", { exact: true }).waitFor();
    await prev.click();
    await nav.getByText("1 of 3", { exact: true }).waitFor();
    assert.equal(await prev.isDisabled(), true);
    assert.equal(new URL(page.url()).pathname, "/movements/SAMPLE-NEW");
    assert.deepEqual(listing, [direct ? expectedScope : expectedScope + "&includeIdentification=1"],
      "Only the list requests identification counts; browsing reuses its movement order");
    assert.deepEqual(dates, [direct, false, false, false]);
    assert.equal(await page.getByRole("main").getByRole("link", { name: /Movements/ }).getAttribute("href"), "/movements?" + expectedScope);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px ${direct ? "direct link" : "movement list"}`);
  } finally {
    await context.close();
  }
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.STOCK_CHROMIUM_EXECUTABLE, headless: true });
  try {
    await verify(browser, 390, false);
    await verify(browser, 1280, false);
    await verify(browser, 390, true);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
