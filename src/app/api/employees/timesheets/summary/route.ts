import { withPersistence } from "@/composition/postgres/route";
import { listLoyverseAccounts } from "@/composition/loyverse-accounts";
import { NextResponse } from "next/server";
import { getConfig } from "@/config";
import { createBusinessDatabase } from "@/composition/postgres/service";
import { workLogUatEnabled, workLogUatEmployees, workLogUatShopIds } from "@/composition/work-log-uat";
import { readWorkLogUatSummary } from "@/modules/hr/work-log-server";
import {
  listEmployees,
  listEmployeeTimesheetsForMonth,
} from "@/modules/hr/server";

export const runtime = "nodejs";

async function GETOperation(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const month = searchParams.get("month")?.trim() || "";
  const shopId = searchParams.get("shopId")?.trim() || "";
  if (!isValidMonth(month)) {
    return NextResponse.json(
      { ok: false, error: "Enter a valid summary month." },
      { status: 400 },
    );
  }

  try {
    const config = getConfig();
    const shops = (await listLoyverseAccounts(config)).map(({ id, shopName }) => ({
      id,
      name: shopName,
    }));
    if (shopId && !shops.some((shop) => shop.id === shopId)) {
      return NextResponse.json(
        { ok: false, error: "Shop not found." },
        { status: 400 },
      );
    }

    const storage = createBusinessDatabase();
    if (workLogUatEnabled()) {
      const days = new Date(`${month}-01T00:00:00Z`);
      days.setUTCMonth(days.getUTCMonth() + 1, 0);
      const dates = Array.from({ length: days.getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
      const { employees, timesheets } = await readWorkLogUatSummary(storage, workLogUatEmployees, dates);
      const scopedTimesheets = timesheets
        .filter(row => workLogUatShopIds.has(row.shopId) && (!shopId || row.shopId === shopId))
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      return NextResponse.json({ ok: true, month, shopId: shopId || null, shops, employees, timesheets: scopedTimesheets },
        { headers: { "Cache-Control": "no-store" } });
    }
    const [employees, timesheets] = await Promise.all([
      listEmployees({ storage }),
      listEmployeeTimesheetsForMonth({
        storage,
        month,
        shopId,
      }),
    ]);
    return NextResponse.json({
      ok: true,
      month,
      shopId: shopId || null,
      shops,
      employees,
      timesheets,
    });
  } catch (error) {
    console.error("Failed to load employee timesheet summary", {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { ok: false, error: "Failed to load timesheet summary." },
      { status: 500 },
    );
  }
}

function isValidMonth(value: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(value)) return false;
  const month = Number(value.slice(5));
  return month >= 1 && month <= 12;
}

export const GET = withPersistence(GETOperation);
