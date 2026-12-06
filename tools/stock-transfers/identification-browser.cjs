/* eslint-disable @typescript-eslint/no-require-imports -- Browser fixture, no live data or writes. */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const origin = `http://127.0.0.1:${process.env.STOCK_TEST_PORT || 3202}`;
const seed = {
  status: "delivered", packingDate: "2026-12-05T18:00:00Z", shopQuantities: { Riverside: 19 },
  sourceLocations: ["Home"], itemCount: 6, totalQuantity: "19",
};
const records = [
  { ...seed, id: "SAMPLE-MOVE-SIX", identification: { identified: 5, total: 6 } },
  { ...seed, id: "SAMPLE-MOVE-TWO", status: "created", packingDate: "2026-12-06T04:00:00Z",
    totalQuantity: "12", shopQuantities: { "Old Town": 12 }, itemCount: 2, identification: { identified: 1, total: 2 } },
  { ...seed, id: "SAMPLE-MOVE-NONE", packingDate: "2026-12-05T10:00:00Z", itemCount: 1, totalQuantity: "2", shopQuantities: { Riverside: 2 } },
];

async function verify(browser, width) {
  const desktop = width > 767;
  const context = await browser.newContext({
    viewport: { width, height: 860 }, isMobile: !desktop, hasTouch: !desktop,
    timezoneId: "Asia/Bangkok", serviceWorkers: "block",
  });
  const requests = [], unexpected = [], errors = [];
  await context.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && request.method() === "GET") {
      if (url.pathname === "/api/movements") {
        requests.push(url.searchParams.toString());
        return route.fulfill({ json: { records } });
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
    }
    unexpected.push(request.method() + " " + url.origin + url.pathname);
    return route.abort();
  });

  try {
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    page.on("pageerror", error => errors.push(error.message));
    const date = page.getByRole("button", { name: "6 December 2026, 2 movements, 31 units, 6 of 8 items identified", exact: true });
    const record = page.getByRole("link", { name: "View movement SAMPLE-MOVE-SIX, 5 of 6 items identified", exact: true });
    assert.equal((await page.goto(origin + "/movements?fromDate=2026-12-01&toDate=2026-12-31")).status(), 200);

    if (desktop) {
      await date.waitFor();
      assert.match(await date.innerText(), /6\/8 identified/);
      const legacyDate = page.getByRole("button", { name: "5 December 2026, 1 movements, 2 units", exact: true });
      assert.doesNotMatch(await legacyDate.innerText(), /identified/);
      assert.ok(await date.evaluate(element => {
        const badge = element.querySelector("[data-complete]");
        const outer = element.getBoundingClientRect(), inner = badge.getBoundingClientRect();
        return inner.top >= outer.top && inner.bottom <= outer.bottom && inner.right <= outer.right;
      }), "The calendar badge fits inside its date cell");
      await date.click();
      const dialog = page.getByRole("dialog", { name: /6 December 2026/ });
      await dialog.getByRole("link", { name: "View movement SAMPLE-MOVE-SIX, 5 of 6 items identified", exact: true }).waitFor();
      await dialog.getByRole("link", { name: "View movement SAMPLE-MOVE-TWO, 1 of 2 items identified", exact: true }).waitFor();
      assert.equal(await dialog.getByRole("link").count(), 2);
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
    } else {
      await record.waitFor();
      assert.match(await record.innerText(), /5\/6 identified/);
      assert.match(await record.innerText(), /Delivered/);
      const legacy = page.getByRole("link", { name: "View movement SAMPLE-MOVE-NONE", exact: true });
      assert.doesNotMatch(await legacy.innerText(), /identified/);
      assert.equal(await page.getByRole("button", { name: /needs identification/i }).count(), 0);
      await page.getByText("Calendar", { exact: true }).click();
      await date.waitFor();
      assert.match(await date.innerText(), /6\/8/);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(requests, ["fromDate=2026-12-01&toDate=2026-12-31&includeIdentification=1"]);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px ${desktop ? "calendar and date dialog" : "movement cards and calendar fallback"}`);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.STOCK_CHROMIUM_EXECUTABLE, headless: true });
  try { for (const width of [320, 390, 820, 1280]) await verify(browser, width); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
