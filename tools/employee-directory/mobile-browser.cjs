/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Playwright smoke with synthetic API fixtures. */
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

const origin = `http://127.0.0.1:${process.env.STOCK_TEST_PORT || 3197}`;
const stamp = "2026-11-02T08:00:00Z";
const names = ["Mali Sample", "สินี ตัวอย่าง", "Nok Sample", "LongEmployeeNameWithoutSpacesForSmallScreenTesting"];
const fixture = Array.from({ length: 22 }, (_, index) => {
  const id = `SAMPLE-${String(index + 1).padStart(2, "0")}`;
  return {
    id, name: names[index] || `Sample Person ${index + 1}`, phone: index === 2 ? "" : `+6600000${String(index).padStart(4, "0")}`,
    status: index === 2 ? "inactive" : "active", hiredDate: "2026-10-12",
    terminatedDate: index === 2 ? "2026-10-25" : "", createdAt: stamp, updatedAt: stamp, createdBy: "fixture",
    compensation: index === 2 ? null : {
      employeeId: id, baseSalary: 9500, commission: 0, createdAt: stamp, updatedAt: stamp,
      updatedBy: "fixture", effectiveFrom: "2026-10-12", compensationType: index === 1 ? "daily" : "monthly",
      commissionType: index === 0 ? "sales_bucket" : "none", commissionBucketSales: 10000,
      commissionBucketAmount: 70, commissionRoundupThreshold: 8000,
    },
  };
});

async function verify(browser, width) {
  const mobile = width < 768;
  const context = await browser.newContext({
    viewport: { width, height: 844 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
  });
  const rows = structuredClone(fixture);
  const unexpected = [], writes = [], errors = [];
  let reads = 0, failOnce = width === 390;
  const employeeById = id => rows.find(row => row.id === id);
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    if (url.origin === origin && method === "GET") {
      if (url.pathname === "/api/employees") {
        reads++;
        if (failOnce) {
          failOnce = false;
          return route.fulfill({ status: 503, json: { ok: false, error: "Synthetic directory failure" } });
        }
        return route.fulfill({ json: { ok: true, employees: rows } });
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
    }
    const match = /^\/api\/employees\/(SAMPLE-\d+)$/.exec(url.pathname);
    if (url.origin === origin && method === "PATCH" && match && employeeById(match[1])) {
      const payload = request.postDataJSON(), employee = employeeById(match[1]);
      writes.push({ method, id: employee.id, payload });
      Object.assign(employee, payload);
      return route.fulfill({ json: { ok: true, employee } });
    }
    if (url.origin === origin && method === "POST" && url.pathname === "/api/employees") {
      const payload = request.postDataJSON(), employee = { ...fixture[0], ...payload, id: "SAMPLE-23", compensation: null };
      writes.push({ method, payload });
      rows.unshift(employee);
      return route.fulfill({ json: { ok: true, employee } });
    }
    unexpected.push(method + " " + url.origin + url.pathname);
    return route.abort();
  });

  try {
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(12000);
    assert.equal((await page.goto(origin + "/employees")).status(), 200);

    if (!mobile) {
      await page.getByRole("columnheader", { name: "Employee", exact: true }).waitFor();
      await page.getByRole("row", { name: /Mali Sample/ }).getByText("Mali Sample", { exact: true }).waitFor();
      assert.equal(await page.getByRole("region", { name: "Employee directory" }).count(), 0);
      await page.getByRole("button", { name: "Edit Mali Sample" }).click();
      await page.getByRole("dialog", { name: "Edit employee" }).getByRole("button", { name: "Cancel" }).click();
      assert.deepEqual(writes, []);
    } else {
      const directory = page.getByRole("region", { name: "Employee directory" });
      const search = directory.getByRole("textbox", { name: "Search employees" });
      const filters = directory.getByRole("group", { name: "Filter employee status" });
      const mali = directory.getByRole("article", { name: "Mali Sample" });
      const details = mali.locator("summary");
      const pagination = directory.getByRole("navigation", { name: "Employee pages" });
      assert.equal(await page.getByRole("table").count(), 0, "Desktop table is hidden on mobile");
      assert.equal(await page.getByRole("link", { name: "Salary advances", exact: true }).count(), 1);
      assert.equal(await page.getByRole("button", { name: "Add employee", exact: true }).count(), 1);
      if (width === 390) {
        await page.getByText("Synthetic directory failure").waitFor();
        await directory.getByText("Employee directory unavailable.").waitFor();
        await page.getByRole("button", { name: "Refresh employees" }).click();
      }
      await mali.waitFor();
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      assert.ok(await fits(), "No horizontal scrolling");
      const searchTarget = directory.locator(".ant-input-affix-wrapper");
      for (const [label, control] of [["search", searchTarget], ["filters", filters.getByRole("button", { name: /^All/ })], ["details", details], ["edit", mali.getByRole("button", { name: "Edit Mali Sample" })]]) {
        assert.ok((await control.boundingBox()).height >= 44, `${label} has a touch target of at least 44px at ${width}px`);
      }
      assert.equal(await mali.getByText("Base salary").isVisible(), false);
      assert.equal(await mali.getByRole("link", { name: fixture[0].phone }).getAttribute("href"), `tel:${fixture[0].phone}`);
      await details.click();
      await mali.getByText("Base salary").waitFor();
      await mali.getByText("SAMPLE-01", { exact: true }).waitFor();
      assert.ok(await fits(), "Expanded compensation and ID fit");
      await details.click();

      await pagination.getByRole("button", { name: "Next" }).click();
      await directory.getByText("Showing 21–22 of 22").waitFor();
      await directory.getByRole("article", { name: "Sample Person 22" }).waitFor();
      await search.fill("  sample-01  ");
      await directory.getByText("Showing 1–1 of 1").waitFor();
      await mali.waitFor();
      await search.fill(fixture[2].name);
      await filters.getByRole("button", { name: /^Active/ }).click();
      await directory.getByText("No employees found.").waitFor();
      await filters.getByRole("button", { name: /^Inactive/ }).click();
      const nok = directory.getByRole("article", { name: "Nok Sample" });
      await nok.getByText("No phone number").waitFor();
      await search.fill("");
      await filters.getByRole("button", { name: /^All/ }).click();
      await directory.getByText("Showing 1–20 of 22").waitFor();
      assert.ok(await fits(), "Long names and controls fit narrow viewports");
      if (width === 390 && process.env.STOCK_EMPLOYEE_SCREENSHOT_DIR) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(process.env.STOCK_EMPLOYEE_SCREENSHOT_DIR, "employees-mobile.png") });
      }
      if (width === 390) {
        await mali.getByRole("button", { name: "Edit Mali Sample" }).click();
        const edit = page.getByRole("dialog", { name: "Edit employee" });
        await edit.getByRole("textbox", { name: "Name" }).fill("Mali Edited");
        assert.ok((await edit.boundingBox()).width <= width);
        await edit.getByRole("button", { name: "Save changes" }).click();
        const saved = directory.getByRole("article", { name: "Mali Edited" });
        await saved.waitFor();
        assert.equal(writes[0].method, "PATCH");
        assert.equal(writes[0].id, "SAMPLE-01");
        assert.equal(writes[0].payload.baseSalary, 9500);
        assert.equal(writes[0].payload.commissionType, "sales_bucket");
        await saved.locator("summary").click();
        await saved.getByRole("button", { name: "Deactivate Mali Edited" }).click();
        const confirm = page.getByText("Deactivate employee?", { exact: true });
        await confirm.waitFor();
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        assert.equal(writes.length, 1, "Cancelling confirmation sends no request");
        await saved.getByRole("button", { name: "Deactivate Mali Edited" }).click();
        await page.getByRole("button", { name: "Deactivate", exact: true }).click();
        await saved.getByText("Inactive", { exact: true }).waitFor();
        assert.deepEqual(Object.keys(writes[1].payload).sort(), ["status", "terminatedDate"]);
        assert.equal(writes[1].payload.status, "inactive");
        assert.match(writes[1].payload.terminatedDate, /^\d{4}-\d{2}-\d{2}$/);
        await saved.getByRole("button", { name: "Activate Mali Edited" }).click();
        await page.getByRole("button", { name: "Activate", exact: true }).click();
        await saved.getByText("Active", { exact: true }).waitFor();
        assert.deepEqual(writes[2].payload, { status: "active", terminatedDate: "" });

        await page.getByRole("button", { name: "Add employee", exact: true }).click();
        const create = page.getByRole("dialog", { name: "Add employee" });
        await create.getByRole("textbox", { name: "Name" }).fill("New Sample Employee");
        await create.getByRole("button", { name: "Add employee", exact: true }).click();
        await directory.getByRole("article", { name: "New Sample Employee" }).waitFor();
        assert.equal(writes[3].method, "POST");
        assert.equal(writes[3].payload.name, "New Sample Employee");
        assert.equal(writes.length, 4);
      } else {
        assert.deepEqual(writes, []);
      }
    }
    assert.ok(reads > 0);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px`);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.STOCK_CHROMIUM_EXECUTABLE, headless: true });
  try {
    for (const width of [320, 390, 430, 1280]) await verify(browser, width);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
