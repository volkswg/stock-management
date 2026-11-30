import "server-only";
import { PostgresWorkforceStore, readWorkLogSettledMonths, type WorkforceStorage } from "./infrastructure/postgres/workforce-store";
import { workforceRuntime } from "./infrastructure/workforce-runtime";
import { reviewCompletedWorkLogs, saveCompletedWorkLogs, type WorkLogReader } from "./application/completed-work-logs";
import type { WorkLogBatch } from "./work-log-contracts";

function workLogStore(storage: WorkforceStorage): WorkLogReader & Pick<PostgresWorkforceStore,"appendTimesheet"> {
  const attendance = new PostgresWorkforceStore(storage);
  return {
    isEmployeeActive: employeeId => attendance.isWorkLogEmployeeActive(employeeId),
    readAttendance: (employeeId, dates) => attendance.readWorkLogAttendance(employeeId, dates),
    readSettledMonths: (employeeId, months) => readWorkLogSettledMonths(storage, employeeId, months),
    appendTimesheet: entry => attendance.appendTimesheet(entry),
  };
}

export async function reviewEmployeeWorkLogs(storage: WorkforceStorage, employeeId: string, dates: readonly string[]) {
  return reviewCompletedWorkLogs(employeeId, dates, workLogStore(storage), workforceRuntime.today());
}

export async function saveEmployeeWorkLogs(storage: WorkforceStorage, batch: WorkLogBatch, availableShops: ReadonlySet<string>) {
  return saveCompletedWorkLogs(batch, workLogStore(storage), availableShops, workforceRuntime);
}

// This projection is used only by the protected fixture-only UAT overlay.
export async function readWorkLogUatSummary(storage: WorkforceStorage, fixtures: readonly { id: string; name: string }[], dates: readonly string[]) {
  const store = new PostgresWorkforceStore(storage);
  const employees = (await Promise.all(fixtures.map(async ({ id, name }) =>
    await store.isWorkLogEmployeeActive(id) ? { id, name, status: "active" as const, compensation: null } : null
  ))).filter(employee => employee !== null);
  const timesheets = (await Promise.all(employees.map(employee => store.readWorkLogAttendance(employee.id, dates)))).flat();
  return { employees, timesheets };
}
