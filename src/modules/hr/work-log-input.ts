import { isRecord } from "@/shared/lib/is-record";
import { MAX_WORK_LOG_DATES, WORK_LOG_MODE, type WorkLogBatch, type WorkLogDate } from "./work-log-contracts";

function text(value: unknown) {
  return typeof value === "string" && value.length <= 200 ? value.trim() : "";
}

export function validWorkLogDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value &&
    value >= "0100-01-01";
}

export function parseWorkLogSelection(employee: unknown, dates: unknown) {
  const employeeId = text(employee);
  if (!employeeId || !Array.isArray(dates) || !dates.length || dates.length > MAX_WORK_LOG_DATES ||
      dates.some(date => typeof date !== "string" || !validWorkLogDate(date)) ||
      new Set(dates).size !== dates.length) return null;
  return { employeeId, dates: (dates as string[]).slice().sort() };
}

export function parseWorkLogBatch(input: unknown): WorkLogBatch | null {
  if (!isRecord(input) || input.mode !== WORK_LOG_MODE || !Array.isArray(input.dates) ||
      input.dates.length > MAX_WORK_LOG_DATES) return null;
  const selection = parseWorkLogSelection(input.employeeId, input.dates.map(row => isRecord(row) ? row.date : undefined));
  if (!selection) return null;
  const rows: WorkLogDate[] = [];
  for (const row of input.dates) {
    if (!isRecord(row) || typeof row.date !== "string" || (row.workdayType !== "full" && row.workdayType !== "half")) return null;
    const shopId = text(row.shopId);
    if (!shopId) return null;
    rows.push({ date: row.date, shopId, workdayType: row.workdayType });
  }
  return {
    mode: WORK_LOG_MODE, employeeId: selection.employeeId,
    dates: rows.sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export function workLogUnits(dates: readonly WorkLogDate[]) {
  return dates.reduce((sum, day) => sum + (day.workdayType === "half" ? 0.5 : 1), 0);
}
