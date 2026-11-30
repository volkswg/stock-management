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
