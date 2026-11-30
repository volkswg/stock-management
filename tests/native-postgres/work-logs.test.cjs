/* eslint-disable @typescript-eslint/no-require-imports -- Actual pure owners with injected offline ports and browser storage. */
require('../helpers/postgres-runtime.cjs');
const test=require('node:test'),assert=require('node:assert/strict');
const {parseWorkLogBatch,parseWorkLogSelection,validWorkLogDate}=require('../../src/modules/hr/work-log-input.ts');
const {reviewCompletedWorkLogs,saveCompletedWorkLogs}=require('../../src/modules/hr/application/completed-work-logs.ts');
const {beginWorkLogSave,readPendingWorkLogs,requestWorkLogReview,submitWorkLogs}=require('../../src/modules/hr/ui/work-logs-api.ts');
const today='2026-11-30';
const day=(date,shopId='S',workdayType='full')=>({date,shopId,workdayType});
const batch=(...dates)=>({mode:'completed-work-logs',employeeId:'E',dates});
const dt=date=>date+'T02:00:00.000Z';
const attend=(date,status='work',isOpen=false,shopId='Other')=>({employeeId:'E',shopId,status,isOpen,createdAt:dt(date)});
function fixture({active=true,attendance=[],settled=[]}={}){
 const calls=[],rows=[];
 const store={
  isEmployeeActive:async id=>{calls.push(['employee',id]);return active;},
  readAttendance:async(id,dates)=>{calls.push(['attendance',id,dates]);return attendance;},
  readSettledMonths:async(id,months)=>{calls.push(['settlements',id,months]);return settled;},
  appendTimesheet:async row=>rows.push(row),
 };
 let ids=0;
 const runtime={today:()=>today,timestamp:dt,nextTimestamp:()=> '2026-11-30T04:00:00.000Z',createId:()=>String(++ids)};
 return{calls,rows,store,runtime};
}
test('strict date selection accepts month boundaries, rejects impossible/future-shaped date values and duplicate or oversized submissions',()=>{
 assert.equal(validWorkLogDate('2024-02-29'),true);
 for(const bad of ['2026-02-29','2026-11-31','2026-2-01','2026-11-01T00:00:00Z','0000-05-01'])assert.equal(validWorkLogDate(bad),false);
 assert.equal(parseWorkLogSelection('E',['2026-11-01','2026-11-01']),null);
 assert.equal(parseWorkLogSelection('E',new Array(63).fill('2026-11-01')),null);
 assert.equal(parseWorkLogBatch(batch(day('2026-11-01','S','bad'))),null);
 assert.equal(parseWorkLogBatch(batch(day('2026-11-01',''))),null);
 assert.deepEqual(parseWorkLogBatch(batch(day('2026-11-01'),day('2026-10-31','T','half'))).dates,
  [day('2026-10-31','T','half'),day('2026-11-01')]);
});
test('review sees conflicts across shops, gives precedence to leave and distinguishes open shifts and settled months',async()=>{
 const dates=['2026-10-30','2026-11-25','2026-11-26','2026-11-27','2026-11-28','2026-12-01'];
 const f=fixture({settled:['2026-10'],attendance:[
  attend('2026-11-25'),attend('2026-11-26','work',true),attend('2026-11-27','work',true),attend('2026-11-27','leave'),
 ]});
 assert.deepEqual(await reviewCompletedWorkLogs('E',dates,f.store,today),[
  {date:dates[0],code:'settled-payroll'},
  {date:dates[1],code:'already-logged'},
  {date:dates[2],code:'open-shift'},
  {date:dates[3],code:'leave'},
  {date:dates[5],code:'future-date'},
 ]);
 assert.deepEqual(f.calls,[['employee','E'],['attendance','E',dates],['settlements','E',['2026-10','2026-11','2026-12']]]);
 assert.equal(f.rows.length,0);
 const inactive=fixture({active:false});
 assert.deepEqual(await reviewCompletedWorkLogs('E',[dates[0]],inactive.store,today),[{date:dates[0],code:'employee-unavailable'}]);
 assert.equal(inactive.calls.length,1);
});
test('save validates every date before writing, creates closed rows with exact shop and half-day overrides',async()=>{
 let f=fixture({attendance:[attend('2026-11-27')]});
 const entries=[day('2026-11-25'), day('2026-11-27','OTHER','half')];
 assert.deepEqual(await saveCompletedWorkLogs(batch(...entries),f.store,new Set(['S','OTHER']),f.runtime),{issues:[{date:'2026-11-27',code:'already-logged'}]});
 assert.equal(f.rows.length,0);
 f=fixture();
 assert.deepEqual(await saveCompletedWorkLogs(batch(...entries),f.store,new Set(['S']),f.runtime),{issues:[{date:'2026-11-27',code:'shop-unavailable'}]});
 assert.equal(f.rows.length,0);
 assert.deepEqual(await saveCompletedWorkLogs(batch(...entries),f.store,new Set(['S','OTHER']),f.runtime),{receipt:{ok:true,savedDates:['2026-11-25','2026-11-27'],workdayUnits:1.5}});
 assert.deepEqual(f.rows.map(row=>[row.status,row.isOpen,row.shopId,row.workdayType]),[['work',false,'S','full'],['work',false,'OTHER','half']]);
 assert.ok(f.rows.every(row=>row.updatedAt!==row.createdAt));
});
function browserStorage(){
 const values=new Map();
 global.sessionStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
 return values;
}
test('browser recovery sends exactly the same batch and key after lost acknowledgement and refuses a second pending intent',async()=>{
 const values=browserStorage(),sent=[];
 const intent=batch(day('2026-11-27','S','half'),day('2026-11-25'));
 const pending=beginWorkLogSave(intent),dateList=['2026-11-25','2026-11-27'];
 global.fetch=async (url,options)=>{
  sent.push([url,options.headers['Idempotency-Key'],options.body]);
  if(sent.length===1)throw Error('response lost');
  return Response.json({ok:true,savedDates:dateList,workdayUnits:1.5},{status:201});
 };
 await assert.rejects(submitWorkLogs(pending),/response lost/);
 assert.throws(()=>beginWorkLogSave(batch(day('2026-11-29'))),/previous/);
 assert.deepEqual(readPendingWorkLogs(),pending);
 assert.deepEqual(await submitWorkLogs(readPendingWorkLogs()),{receipt:{ok:true,savedDates:dateList,workdayUnits:1.5}});
 assert.deepEqual(sent[1],sent[0]);assert.equal(values.size,0);
});
test('only a validated no-write conflict clears pending state, and review sends no mutation',async()=>{
 const values=browserStorage(),p=beginWorkLogSave(batch(day('2026-11-25')));
 global.fetch=async()=>Response.json({ok:true,savedDates:['2026-11-29'],workdayUnits:1},{status:201});
 await assert.rejects(submitWorkLogs(p),/not confirmed/);assert.equal(values.size,1);
 global.fetch=async()=>Response.json({ok:false,code:'work_log_batch_conflict',issues:[{date:'2026-11-25',code:'leave'}]},{status:409});
 assert.deepEqual(await submitWorkLogs(p),{issues:[{date:'2026-11-25',code:'leave'}]});assert.equal(values.size,0);
 global.fetch=async (url,options)=>{
  assert.equal(options.method,undefined);
  const qs=new URL(url,'https://example.invalid').searchParams;
  assert.equal(qs.get('mode'),'completed-work-logs');assert.equal(qs.get('employeeId'),'E');assert.deepEqual(qs.getAll('date'),['2026-11-25']);
  return Response.json({ok:true,issues:[]});
 };
 assert.deepEqual(await requestWorkLogReview('E',['2026-11-25']),[]);
});
