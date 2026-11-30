"use client";

import { Alert, Button, ConfigProvider, Modal, Select } from "antd";
import { useRef, useState } from "react";
import dayjs from "dayjs";
import type { EmployeeWorkdayType } from "../contracts";
import { MAX_WORK_LOG_DATES, WORK_LOG_MODE, type WorkLogDate, type WorkLogIssue, type WorkLogIssueCode, type WorkLogReceipt } from "../work-log-contracts";
import { validWorkLogDate, workLogUnits } from "../work-log-input";
import { beginWorkLogSave, readPendingWorkLogs, requestWorkLogReview, submitWorkLogs } from "./work-logs-api";
import styles from "./workLogs.module.css";

type Employee = { id: string; name: string; status: "active" | "inactive" };
type Shop = { id: string; name: string };
type DraftOverride = { shopId: string; workdayType: EmployeeWorkdayType };
const weekdays = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const workdayOptions = [{label:"Full day", value:"full"}, {label:"Half day", value:"half"}];
const issueLabels: Record<WorkLogIssueCode,string> = {
  "already-logged": "Already logged", "open-shift": "Open shift · use Tracker",
  "leave": "Leave recorded", "settled-payroll": "Payroll settled",
  "employee-unavailable": "Employee is not active", "future-date": "Future date",
  "shop-unavailable": "Shop unavailable",
};

function recover() {
  try { return {pending:readPendingWorkLogs(), failed:false}; }
  catch { return {pending:null, failed:true}; }
}

export function WorkLogBatchDialog({ employees, shops, initialDate, defaultShopId, today, onClose, onSaved }: {
  employees: readonly Employee[]; shops: readonly Shop[]; initialDate: string; defaultShopId: string; today: string;
  onClose: () => void; onSaved: (receipt: WorkLogReceipt) => void;
}) {
  const [recovery] = useState(recover);
  const [employeeId,setEmployeeId] = useState(recovery.pending?.batch.employeeId ?? "");
  const [shopId,setShopId] = useState(defaultShopId || shops[0]?.id || "");
  const [workdayType,setWorkdayType] = useState<EmployeeWorkdayType>("full");
  const [dates,setDates] = useState<string[]>(recovery.pending?.batch.dates.map(day => day.date) ?? (initialDate <= today ? [initialDate] : []));
  const [month,setMonth] = useState((initialDate <= today ? initialDate : today).slice(0,7));
  const [mode,setMode] = useState<"pick"|"range">("pick");
  const [start,setStart] = useState("");
  const [end,setEnd] = useState("");
  const [issues,setIssues] = useState<WorkLogIssue[]>([]);
  const [overrides,setOverrides] = useState<Record<string,DraftOverride>>(() =>
    Object.fromEntries(recovery.pending?.batch.dates.map(day => [day.date,{shopId:day.shopId,workdayType:day.workdayType}]) ?? []));
  const [editingDate,setEditingDate] = useState("");
  const [review,setReview] = useState(Boolean(recovery.pending));
  const [pending,setPending] = useState(recovery.pending);
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const [error,setError] = useState("");

  const displayMonth = dayjs(month+"-01");
  const cells = Array.from({length:Math.ceil((displayMonth.day()+displayMonth.daysInMonth())/7)*7},(_,i)=>
    displayMonth.startOf("week").add(i, "day"));
  const issueFor = new Map(issues.map(issue => [issue.date,issue.code]));
  const selected = new Set(dates);
  const days: WorkLogDate[] = dates.map(date => ({date, ...(overrides[date] ?? {shopId,workdayType})}));
  const ready = days.filter(day => !issueFor.has(day.date));
  const employeeName = employees.find(employee => employee.id===employeeId)?.name ?? "Selected employee";
  const qty = (n: number, label: string) => n + " " + label + (n===1 ? "" : "s");
  const label = (date: string) => dayjs(date).format("ddd, D MMM YYYY");

  function pick(date: string) {
    setError("");
    if (selected.has(date)) {
      setDates(dates.filter(day=>day!==date));
      setOverrides(({[date]:unused,...keep}) => { void unused; return keep; });
    } else if (dates.length>=MAX_WORK_LOG_DATES) setError("Choose up to "+MAX_WORK_LOG_DATES+" dates per batch.");
    else setDates([...dates,date].sort());
  }

  function addRange() {
    if (!validWorkLogDate(start) || !validWorkLogDate(end) || start>end || end>today) {
      setError("Choose a valid date range ending today or earlier.");return;
    }
    const range = new Set(dates);
    for (let date=dayjs(start); date.format("YYYY-MM-DD")<=end; date=date.add(1,"day")) {
      range.add(date.format("YYYY-MM-DD"));
      if (range.size>MAX_WORK_LOG_DATES) {
        setError("Choose up to "+MAX_WORK_LOG_DATES+" dates per batch.");return;
      }
    }
    setDates([...range].sort());setError("");
  }

  async function check() {
    if (lock.current || recovery.failed || !employeeId || !dates.length || !shopId || pending) return;
    lock.current=true;setBusy(true);setError("");
    try {
      setIssues(await requestWorkLogReview(employeeId,dates));
      setReview(true);
    } catch (failure) {setError(failure instanceof Error ? failure.message : "Could not review these dates.");}
    finally {lock.current=false;setBusy(false);}
  }

  async function save() {
    if (lock.current || recovery.failed || (!pending && (!ready.length || issues.length || editingDate))) return;
    lock.current=true;setBusy(true);setError("");
    try {
      const request = pending ?? beginWorkLogSave({mode:WORK_LOG_MODE,employeeId,dates:days});
      setPending(request);
      const response = await submitWorkLogs(request);
      setPending(null);
      if ("issues" in response) {
        setIssues(response.issues);
        setError("No work logs were saved. Review the blocked dates.");
      } else onSaved(response.receipt);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The work log save was not confirmed.");
    } finally {lock.current=false;setBusy(false);}
  }

  function removeBlocked() {
    if (!issues.length || busy || pending) return;
    setDates(ready.map(day=>day.date));
    setIssues([]);
    setError("");
    setEditingDate("");
  }

  return <ConfigProvider theme={{token:{controlHeightLG:44}}}><Modal open title={review ? "Review work logs" : "Add work logs"} wrapClassName={styles.modal}
    width={580} mask={{closable:!busy}} keyboard={!busy} closable={!busy}
    onCancel={()=>{if (!lock.current) onClose();}}
    footer={<div className={styles.footer}>
      <Button disabled={busy} onClick={()=>{
        if (lock.current) return;
        if (review && !pending && !recovery.failed) {setReview(false);setEditingDate("");setError("");}
        else onClose();
      }}>{review&&!pending&&!recovery.failed?"Back":pending||recovery.failed?"Close":"Cancel"}</Button>
      {review ? <Button type="primary" loading={busy}
        disabled={recovery.failed || (!pending && (!ready.length || issues.length>0 || !!editingDate))}
        onClick={()=>void save()}>{pending?"Check previous save":"Save "+qty(ready.length,"work date")}</Button> :
        <Button type="primary" loading={busy} disabled={recovery.failed || !employeeId || !shopId || !dates.length}
          onClick={()=>void check()}>Review {qty(dates.length,"date")}</Button>}
    </div>}>
    <div className={styles.body}>
      {recovery.failed && <Alert type="error" showIcon title="The previous save cannot be recovered in this tab. Check the Timesheets calendar before starting a new batch." />}
      {error && <Alert type="error" showIcon title={error} />}
      {pending && <Alert type="warning" showIcon title="Previous save needs confirmation"
        description="Check the same request again to recover its result. A confirmed batch will not be written twice." />}
      {!review && !recovery.failed ? <>
        <p className={styles.caption}>Step 1 of 2 · For work that has already been completed.</p>
        <label className={styles.field}><span>Employee</span>
          <Select aria-label="Work log employee" size="large" showSearch={{optionFilterProp:"label"}} placeholder="Select an active employee"
            value={employeeId||undefined} disabled={busy}
            options={employees.filter(employee=>employee.status==="active").map(employee=>({value:employee.id,label:employee.name}))}
            onChange={setEmployeeId} />
        </label>
        <div className={styles.twoColumns}>
          <label className={styles.field}><span>Default shop</span><select aria-label="Default shop" value={shopId}
            disabled={busy} onChange={e=>setShopId(e.target.value)}>{shops.map(shop=><option key={shop.id} value={shop.id}>{shop.name}</option>)}</select></label>
          <label className={styles.field}><span>Default workday</span><select aria-label="Default workday" value={workdayType}
            disabled={busy} onChange={e=>setWorkdayType(e.target.value as EmployeeWorkdayType)}>
            {workdayOptions.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        </div>
        <section aria-label="Work dates" className={styles.datePanel}>
          <div className={styles.panelHeader}><strong>Work dates</strong><div className={styles.mode}>
            <button type="button" aria-pressed={mode==="pick"} disabled={busy} onClick={()=>setMode("pick")}>Pick dates</button>
            <button type="button" aria-pressed={mode==="range"} disabled={busy} onClick={()=>setMode("range")}>Date range</button>
          </div></div>
          {mode==="pick"?<>
            <div className={styles.month}><Button aria-label="Previous work month" disabled={busy}
              onClick={()=>setMonth(displayMonth.subtract(1,"month").format("YYYY-MM"))}>‹</Button>
              <strong>{displayMonth.format("MMMM YYYY")}</strong>
              <Button aria-label="Next work month" disabled={busy||month>=today.slice(0,7)}
                onClick={()=>setMonth(displayMonth.add(1,"month").format("YYYY-MM"))}>›</Button>
            </div>
            <div className={styles.calendar} role="group" aria-label={displayMonth.format("MMMM YYYY")+" work dates"}>
              {weekdays.map(day=><span key={day} className={styles.weekday} aria-hidden>{day}</span>)}
              {cells.map(day=>{
                const date=day.format("YYYY-MM-DD");
                return <button key={date} type="button" disabled={busy||!date.startsWith(month)||date>today}
                  aria-label={label(date)} aria-current={date===today?"date":undefined} aria-pressed={selected.has(date)}
                  onClick={()=>pick(date)}>{day.date()}</button>;
              })}
            </div>
          </>:<div className={styles.range}>
            <div className={styles.twoColumns}>
              <label className={styles.field}>Start date<input type="date" value={start} max={today} disabled={busy} onChange={e=>setStart(e.target.value)} /></label>
              <label className={styles.field}>End date<input type="date" value={end} min={start||undefined} max={today} disabled={busy} onChange={e=>setEnd(e.target.value)} /></label>
            </div>
            <Button disabled={busy||!start||!end} onClick={addRange}>Add range</Button>
          </div>}
          <div className={styles.panelHeader}><strong>{qty(dates.length,"date")} selected</strong>
            <Button type="text" disabled={busy||!dates.length} onClick={()=>{setDates([]);setOverrides({});setError("");}}>Clear dates</Button></div>
          <div className={styles.chips}>{dates.map(date=><button key={date} type="button" disabled={busy} aria-label={"Remove "+label(date)}
            onClick={()=>pick(date)}>{dayjs(date).format("D MMM")} ×</button>)}</div>
        </section>
        <p className={styles.caption}>Dates use Bangkok time. Future dates cannot be selected.</p>
      </>:review&&<>
        <p className={styles.caption}>Step 2 of 2 · {employeeName}</p>
        <div className={styles.totals} aria-live="polite">
          <span><strong>{ready.length}</strong> {pending?"in request":"ready to save"}</span>
          <span><strong>{issues.length}</strong> blocked</span>
          <span><strong>{workLogUnits(ready)}</strong> workday units</span>
        </div>
        {!!issues.length&&<div className={styles.conflicts}>
          <Alert type="warning" showIcon title="Some dates cannot be added"
            description="Existing records won’t be changed. Review or exclude the blocked dates to continue." />
          <Button disabled={busy} onClick={removeBlocked}>Exclude {qty(issues.length,"blocked date")}</Button>
        </div>}
        <ul className={styles.reviewList} aria-label="Work dates to review">
          {days.map(day=>{
            const issue=issueFor.get(day.date);
            const editing=editingDate===day.date;
            return <li key={day.date}>
              <div className={styles.reviewRow}>
                <div className={styles.dateStamp}><strong>{dayjs(day.date).format("D")}</strong><span>{dayjs(day.date).format("MMM")}</span></div>
                <div><strong>{label(day.date)}</strong><span className={styles.caption}>
                  {day.workdayType==="full"?"Full day":"Half day"} · {shops.find(shop=>shop.id===day.shopId)?.name??"Shop unavailable"}</span></div>
                <div className={styles.rowAction}><span className={issue?styles.blocked:styles.ready}>
                  {issue?issueLabels[issue]:pending?"In request":"Ready"}</span>
                  {!pending&&(!issue||issue==="shop-unavailable")&&<Button type="text" disabled={busy}
                    aria-label={(editing?"Done editing ":"Edit ")+label(day.date)} onClick={()=>{
                      if (editing&&issue==="shop-unavailable"&&shops.some(shop=>shop.id===day.shopId)) {
                        setIssues(issues.filter(row=>row.date!==day.date));
                      }
                      setEditingDate(editing?"":day.date);
                    }}>{editing?"Done":"Edit"}</Button>}</div>
              </div>
              {editing&&<div className={styles.twoColumns}>
                <label className={styles.field}>Shop<select aria-label={"Shop for "+label(day.date)} value={day.shopId}
                  onChange={e=>setOverrides({...overrides,[day.date]:{shopId:e.target.value,workdayType:day.workdayType}})}>
                  {!shops.some(shop=>shop.id===day.shopId)&&<option value={day.shopId} disabled>Shop unavailable</option>}
                  {shops.map(shop=><option key={shop.id} value={shop.id}>{shop.name}</option>)}</select></label>
                <label className={styles.field}>Workday<select aria-label={"Workday for "+label(day.date)} value={day.workdayType}
                  onChange={e=>setOverrides({...overrides,[day.date]:{shopId:day.shopId,workdayType:e.target.value as EmployeeWorkdayType}})}>
                  {workdayOptions.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              </div>}
            </li>;
          })}
        </ul>
        {!days.length&&<p className={styles.caption}>No dates left to save. Go back to choose more dates.</p>}
      </>}
    </div>
  </Modal></ConfigProvider>;
}
