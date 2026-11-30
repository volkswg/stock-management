import { withPersistence } from "@/composition/postgres/route";
import { listLoyverseAccounts } from "@/composition/loyverse-accounts";
import { NextResponse } from "next/server";
import { getConfig } from "@/config";
import { createBusinessDatabase } from "@/composition/postgres/service";
import { isRecord } from "@/shared/lib/is-record";
import {
  addEmployeeLeave,
  clockInEmployee,
  listEmployeeTimesheets,
  listEmployees,
  EmployeeTimesheetDateConflictError,
  EmployeeTimesheetStatus,
} from "@/modules/hr/server";

import { WORK_LOG_MODE } from "@/modules/hr/work-log-contracts";
import { parseWorkLogBatch, parseWorkLogSelection } from "@/modules/hr/work-log-input";
import { reviewEmployeeWorkLogs, saveEmployeeWorkLogs } from "@/modules/hr/work-log-server";

export const runtime = "nodejs";

async function GETOperation(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  if (searchParams.get("mode") === WORK_LOG_MODE) {
    const selection = parseWorkLogSelection(searchParams.get("employeeId"), searchParams.getAll("date"));
    if (!selection) return NextResponse.json({ ok: false, error: "Select an employee and valid, unique work dates." }, { status: 400 });
    const issues = await reviewEmployeeWorkLogs(createBusinessDatabase(), selection.employeeId, selection.dates);
    return NextResponse.json({ ok: true, issues }, { headers: { "Cache-Control": "no-store" } });
  }
  const date = searchParams.get("date")?.trim() || "";
  const shopId = searchParams.get("shopId")?.trim() || "";
  if (!isValidDate(date)) {
    return NextResponse.json(
      { ok: false, error: "Enter a valid timesheet date." },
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
    const [employees, timesheets] = await Promise.all([
      listEmployees({ storage }),
      listEmployeeTimesheets({ date, storage, shopId }),
    ]);
    return NextResponse.json({
      ok: true,
      date,
      shopId: shopId || null,
      shops,
      employees,
      timesheets,
    });
  } catch (error) {
    console.error("Failed to list employee timesheets", {
      error: getErrorMessage(error),
    });
    return NextResponse.json(
      { ok: false, error: "Failed to load employee timesheets." },
      { status: 500 },
    );
  }
}

async function POSTOperation(request: Request): Promise<NextResponse> {
  const body = await readJsonBody(request);
  if (isRecord(body) && body.mode === WORK_LOG_MODE) {
    const batch = parseWorkLogBatch(body);
    if (!batch) return NextResponse.json({ ok: false, error: "Select valid workday and shop values for each unique work date." }, { status: 400 });
    const shops = new Set((await listLoyverseAccounts(getConfig())).map(shop => shop.id));
    const result = await saveEmployeeWorkLogs(createBusinessDatabase(), batch, shops);
    if ("issues" in result) return NextResponse.json({
      ok: false, code: "work_log_batch_conflict", error: "No work logs were saved. Review the blocked dates.", issues: result.issues,
    }, { status: 409 });
    return NextResponse.json(result.receipt, { status: 201 });
  }
  const employeeId = isRecord(body) ? readString(body.employeeId) : "";
  const shopId = isRecord(body) ? readString(body.shopId) : "";
  const date = isRecord(body) ? readString(body.date) : "";
  const status = isRecord(body) ? readString(body.status) : "";
  const workdayType = isRecord(body) ? readString(body.workdayType) : "";
  if (
    !employeeId ||
    !shopId ||
    !isValidDate(date) ||
    (status !== EmployeeTimesheetStatus.Work &&
      status !== EmployeeTimesheetStatus.Leave) ||
    (status === EmployeeTimesheetStatus.Work &&
      workdayType !== "full" &&
      workdayType !== "half")
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: "Select a valid status, date, employee, and shop.",
      },
      { status: 400 },
    );
  }
  if (date > getBangkokDate()) {
    return NextResponse.json(
      { ok: false, error: "Timesheet date cannot be in the future." },
      { status: 400 },
    );
  }
  const normalizedWorkdayType = workdayType === "half" ? "half" : "full";

  try {
    const config = getConfig();
    if (!(await listLoyverseAccounts(config)).some((shop) => shop.id === shopId)) {
      return NextResponse.json(
        { ok: false, error: "Shop not found." },
        { status: 400 },
      );
    }
    const storage = createBusinessDatabase();
    const employees = await listEmployees({ storage });
    const employee = employees.find((candidate) => candidate.id === employeeId);
    if (!employee) {
      return NextResponse.json(
        { ok: false, error: "Employee not found." },
        { status: 404 },
      );
    }
    if (employee.status !== "active") {
      return NextResponse.json(
        { ok: false, error: "Inactive employees cannot be added." },
        { status: 400 },
      );
    }
    const timesheet =
      status === EmployeeTimesheetStatus.Leave
        ? await addEmployeeLeave({
            date,
            employeeId,
            storage,
            shopId,
          })
        : await clockInEmployee({
            date,
            employeeId,
            storage,
            shopId,
            workdayType: normalizedWorkdayType,
          });
    return NextResponse.json({ ok: true, timesheet }, { status: 201 });
  } catch (error) {
    if (error instanceof EmployeeTimesheetDateConflictError) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: 409 },
      );
    }
    console.error("Failed to add employee timesheet", {
      employeeId,
      shopId,
      error: getErrorMessage(error),
    });
    return NextResponse.json(
      { ok: false, error: "Failed to add employee timesheet." },
      { status: 500 },
    );
  }
}

async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function getBangkokDate(): string {
  return new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Bangkok",
    year: "numeric",
  }).format(new Date());
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const GET = withPersistence(GETOperation);
export const POST = withPersistence(POSTOperation);
