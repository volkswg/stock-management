import type { EmployeeWorkdayType } from "./contracts";

export const WORK_LOG_MODE = "completed-work-logs";
export const MAX_WORK_LOG_DATES = 62;

export type WorkLogDate = { date: string; shopId: string; workdayType: EmployeeWorkdayType };
export type WorkLogBatch = { mode: typeof WORK_LOG_MODE; employeeId: string; dates: WorkLogDate[] };
export type WorkLogIssueCode = "employee-unavailable" | "future-date" | "settled-payroll" |
  "leave" | "open-shift" | "already-logged" | "shop-unavailable";
export type WorkLogIssue = { date: string; code: WorkLogIssueCode };
export type WorkLogReceipt = { ok: true; savedDates: string[]; workdayUnits: number };
