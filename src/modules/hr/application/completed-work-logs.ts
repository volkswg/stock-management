import { EmployeeTimesheetStatus, type EmployeeTimesheet } from "../contracts";
import type { WorkLogBatch, WorkLogIssue, WorkLogIssueCode, WorkLogReceipt } from "../work-log-contracts";
import { workLogUnits } from "../work-log-input";
import { getBangkokDate } from "../domain/attendance-rules";
import type { WorkforceRuntime } from "./ports/workforce";

export type WorkLogReader = {
  isEmployeeActive(employeeId: string): Promise<boolean>;
  readAttendance(employeeId: string, dates: readonly string[]): Promise<EmployeeTimesheet[]>;
  readSettledMonths(employeeId: string, months: readonly string[]): Promise<string[]>;
};

type WorkLogStore = WorkLogReader & {
  appendTimesheet(timesheet: EmployeeTimesheet): Promise<void>;
};

export async function reviewCompletedWorkLogs(employeeId: string, dates: readonly string[], store: WorkLogReader, today: string): Promise<WorkLogIssue[]> {
  if (!await store.isEmployeeActive(employeeId)) return dates.map(date => ({date, code:"employee-unavailable"}));
  const months = [...new Set(dates.map(date => date.slice(0, 7)))];
  const attendance = await store.readAttendance(employeeId, dates);
  const settled = new Set(await store.readSettledMonths(employeeId, months));
  const existing = new Map<string, WorkLogIssueCode>();
  for (const entry of attendance) {
    const date = getBangkokDate(entry.createdAt);
    const prior = existing.get(date);
    if (entry.status === EmployeeTimesheetStatus.Leave) existing.set(date, "leave");
    else if (entry.isOpen && prior !== "leave") existing.set(date, "open-shift");
    else if (!prior) existing.set(date, "already-logged");
  }
  return dates.flatMap(date => {
    const code: WorkLogIssueCode | undefined = date > today ? "future-date" :
      settled.has(date.slice(0, 7)) ? "settled-payroll" : existing.get(date);
    return code ? [{date, code}] : [];
  });
}

// Called inside the same guarded command transaction as the request journal.
// No writes take place until every date and shop in the batch is rechecked.
export async function saveCompletedWorkLogs(input: WorkLogBatch, store: WorkLogStore, availableShops: ReadonlySet<string>,
  runtime: Pick<WorkforceRuntime,"today"|"createId"|"timestamp"|"nextTimestamp">,
): Promise<{issues: WorkLogIssue[]} | {receipt: WorkLogReceipt}> {
  const dates = input.dates.map(day => day.date);
  const conflicts = await reviewCompletedWorkLogs(input.employeeId, dates, store, runtime.today());
  const issues = new Map(conflicts.map(issue => [issue.date, issue]));
  for (const day of input.dates) {
    if (!availableShops.has(day.shopId) && !issues.has(day.date)) issues.set(day.date, {date:day.date, code:"shop-unavailable"});
  }
  if (issues.size) return { issues: [...issues.values()].sort((a,b) => a.date.localeCompare(b.date)) };
  for (const day of input.dates) {
    const createdAt = runtime.timestamp(day.date);
    await store.appendTimesheet({
      id: "ETS-" + runtime.createId(), employeeId: input.employeeId, shopId: day.shopId,
      status: EmployeeTimesheetStatus.Work, isOpen: false, workdayType: day.workdayType,
      createdAt, updatedAt: runtime.nextTimestamp(createdAt),
    });
  }
  return { receipt: { ok: true, savedDates: dates, workdayUnits: workLogUnits(input.dates) } };
}
