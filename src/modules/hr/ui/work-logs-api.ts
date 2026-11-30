import { isRecord } from "@/shared/lib/is-record";
import { WORK_LOG_MODE, type WorkLogBatch, type WorkLogIssue, type WorkLogIssueCode, type WorkLogReceipt } from "../work-log-contracts";
import { parseWorkLogBatch, workLogUnits } from "../work-log-input";

const path = "/api/employees/timesheets";
const pendingKey = "stock-completed-work-logs:v1";
export type PendingWorkLogs = { key: string; batch: WorkLogBatch };

const issueCodes: WorkLogIssueCode[] = [
  "employee-unavailable", "future-date", "settled-payroll",
  "leave", "open-shift", "already-logged", "shop-unavailable",
];

function parseIssues(value: unknown, dates: readonly string[]): WorkLogIssue[] {
  if (!Array.isArray(value) || value.length > dates.length) throw new Error("The work log review could not be confirmed.");
  const known = new Set(dates), seen = new Set<string>();
  const issues: WorkLogIssue[] = [];
  for (const row of value) {
    if (!isRecord(row) || typeof row.date !== "string" || !known.has(row.date) || seen.has(row.date) ||
        !issueCodes.includes(row.code as WorkLogIssueCode)) throw new Error("The work log review could not be confirmed.");
    issues.push({date: row.date, code: row.code as WorkLogIssueCode});
    seen.add(row.date);
  }
  return issues;
}

export async function requestWorkLogReview(employeeId: string, dates: readonly string[]): Promise<WorkLogIssue[]> {
  const query = new URLSearchParams({mode: WORK_LOG_MODE, employeeId});
  for (const date of dates) query.append("date", date);
  const response = await fetch(path + "?" + query, {
    cache:"no-store", headers:{"Accept":"application/json","x-stock-edit-protocol":"row-v1"},
  });
  const result: unknown = await response.json();
  if (!response.ok || !isRecord(result) || result.ok !== true) {
    throw new Error(isRecord(result) && typeof result.error === "string" ? result.error : "Could not review these dates.");
  }
  return parseIssues(result.issues, dates);
}

export function readPendingWorkLogs(): PendingWorkLogs | null {
  const raw = sessionStorage.getItem(pendingKey);
  if (raw === null) return null;
  const stored: unknown = JSON.parse(raw);
  if (!isRecord(stored) || typeof stored.key !== "string" || !/^work-logs:[a-f0-9-]{36}$/.test(stored.key)) {
    throw new Error("The previous work log save needs review.");
  }
  const batch = parseWorkLogBatch(stored.batch);
  if (!batch) throw new Error("The previous work log save needs review.");
  return {key: stored.key, batch};
}

export function beginWorkLogSave(batch: WorkLogBatch): PendingWorkLogs {
  if (readPendingWorkLogs()) throw new Error("Check the previous work log save before starting another one.");
  const normalized = parseWorkLogBatch(batch);
  if (!normalized) throw new Error("Select valid work dates before saving.");
  const pending = {key: "work-logs:" + crypto.randomUUID(), batch: normalized};
  const encoded = JSON.stringify(pending);
  sessionStorage.setItem(pendingKey, encoded);
  if (sessionStorage.getItem(pendingKey) !== encoded) throw new Error("This browser cannot keep this save safe for retry.");
  return pending;
}

export async function submitWorkLogs(pending: PendingWorkLogs): Promise<{issues: WorkLogIssue[]} | {receipt: WorkLogReceipt}> {
  const response = await fetch(path, {
    method:"POST",
    headers:{"Accept":"application/json","Content-Type":"application/json","Idempotency-Key":pending.key},
    body:JSON.stringify(pending.batch),
  });
  const result: unknown = await response.json();
  if (!isRecord(result)) throw new Error("Could not confirm the work log save.");
  const dates = pending.batch.dates.map(date => date.date);
  if (response.status === 409 && result.code === "work_log_batch_conflict") {
    const issues = parseIssues(result.issues, dates);
    if (!issues.length) throw new Error("The work log save needs review.");
    sessionStorage.removeItem(pendingKey);
    return {issues};
  }
  const savedDates = result.savedDates;
  if (!response.ok || result.ok !== true || !Array.isArray(savedDates) ||
      savedDates.length !== dates.length || dates.some((date, i) => date !== savedDates[i]) ||
      result.workdayUnits !== workLogUnits(pending.batch.dates)) {
    throw new Error("The work log save was not confirmed. You can check the same request again.");
  }
  sessionStorage.removeItem(pendingKey);
  return {receipt:{ok:true,savedDates:dates,workdayUnits:result.workdayUnits}};
}
