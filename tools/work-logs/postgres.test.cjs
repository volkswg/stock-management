/* eslint-disable @typescript-eslint/no-require-imports -- Actual HTTP and SQL on the owned synthetic localhost clone only. */
require('../../tests/helpers/postgres-runtime.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),{Client}=require('pg');
const endpoint=new URL(process.env.STOCK_DATABASE_URL);
assert.equal(endpoint.hostname,'127.0.0.1');
assert.equal(endpoint.pathname,'/np_work_logs');
// Use the seeded private metadata table, as the production app does.
process.env.LOYVERSE_ACCOUNT_SOURCE='postgres';
endpoint.username='postgres';endpoint.password='';
const owner=new Client({connectionString:endpoint.toString()});
const {closePool}=require('../../src/infrastructure/persistence/postgres/database.ts');
const {GET,POST}=require('../../src/app/api/employees/timesheets/route.ts');
global.fetch=()=>{throw Error('No external providers allowed in work log acceptance');};
const employee='WORK-LOG-A',other='WORK-LOG-B',shop='work-log-shop-a',otherShop='work-log-shop-b';
const auth={Authorization:'Bearer '+process.env.STOCK_STAGING_AUTH_TOKEN,'x-stock-edit-protocol':'row-v1','Content-Type':'application/json'};
const url='https://synthetic.invalid/api/employees/timesheets';
const date=(d,shopId=shop,workdayType='full')=>({date:d,shopId,workdayType});
const make=(...dates)=>({mode:'completed-work-logs',employeeId:employee,dates});
const preview=(dates,e=employee)=>GET(new Request(url+'?'+new URLSearchParams([
 ['mode','completed-work-logs'],['employeeId',e],...dates.map(date=>['date',date]),
]),{headers:auth}));
const submit=(input,key=crypto.randomUUID())=>POST(new Request(url,{method:'POST',headers:{...auth,...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(input)}));
const count=async()=>Number((await owner.query('SELECT count(*) AS n FROM stock_operational.employee_timesheets WHERE "employeeId"=$1',[employee])).rows[0].n);
const day=async d=>{
 const res=await GET(new Request(url+'?date='+d,{headers:auth}));
 assert.equal(res.status,200,await res.clone().text());return (await res.json()).timesheets;
};
test.before(async()=>{
 await owner.connect();
 const env=(await owner.query('SELECT purpose,isolation_id::text FROM stock_operational.environment')).rows[0];
 assert.equal(env.purpose,'isolated-staging');
 assert.notEqual(env.isolation_id,'349b9289-f684-4ec5-ac22-924b2be1946b');
 await owner.query(`
 INSERT INTO stock_configuration.loyverse_accounts(id,"shopName","accessToken",active,"sortOrder")
 VALUES ('work-log-shop-a','Work log shop A','synthetic-only',true,101),('work-log-shop-b','Work log shop B','synthetic-only',true,102),
 ('work-log-shop-rollback','Rollback fixture','synthetic-only',true,103);
 INSERT INTO stock_operational.employees(id,name,status,"hiredDate")
 VALUES ('WORK-LOG-A','Synthetic evening worker','active','2019-01-01'),('WORK-LOG-B','Synthetic second worker','active','2019-01-01'),
 ('WORK-LOG-INACTIVE','Synthetic inactive','inactive','2019-01-01');
 INSERT INTO stock_operational.employee_timesheets(id,"employeeId","shopId",status,"createdAt","updatedAt","workdayType")
 VALUES ('WORK-LEAVE','WORK-LOG-A','work-log-shop-b','leave','2020-01-10T01:00:00Z','2020-01-10T02:00:00Z',NULL),
 ('WORK-OPEN','WORK-LOG-A','work-log-shop-b','work','2020-01-11T02:00:00Z','2020-01-11T02:00:00Z','full'),
 ('WORK-CLOSED','WORK-LOG-A','work-log-shop-b','work','2020-01-13T18:00:00Z','2020-01-13T19:00:00Z','half'),
 ('OTHER-EMPLOYEE','WORK-LOG-B','work-log-shop-b','work','2020-01-12T02:00:00Z','2020-01-12T03:00:00Z','full');
 INSERT INTO stock_operational.payroll_settlements(id,"employeeId",month,"paidDate",snapshot)
 VALUES('WORK-SETTLED','WORK-LOG-A','2019-12','2020-01-02','{}');
 `);
});
test.after(async()=>{await closePool();await owner.end();});
test('review sees all-shop Bangkok conflicts and paid months without writing',async()=>{
 const n=await count();
 const dates=['2019-12-30','2020-01-10','2020-01-11','2020-01-12','2020-01-14','2999-01-01'];
 const response=await preview(dates);
 assert.equal(response.status,200,await response.clone().text());
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual((await response.json()).issues,[
  {date:dates[0],code:'settled-payroll'},{date:dates[1],code:'leave'},{date:dates[2],code:'open-shift'},
  {date:dates[4],code:'already-logged'},{date:dates[5],code:'future-date'},
 ]);
 assert.deepEqual((await (await preview(['2020-01-12'],'WORK-LOG-INACTIVE')).json()).issues,[{date:'2020-01-12',code:'employee-unavailable'}]);
 assert.equal((await preview(['2020-01-12','2020-01-12'])).status,400);
 assert.equal(await count(),n);
});
test('one atomic save keeps per-date shops and half days, returns closed work, and replays exactly',async()=>{
 const n=await count(),input=make(date('2020-01-12'),date('2020-01-13',otherShop,'half'));
 assert.equal((await submit(input,'')).status,428);
 assert.equal(await count(),n);
 const key=crypto.randomUUID();
 const [a,b]=await Promise.all([submit(input,key),submit(input,key)]);
 assert.equal(a.status,201,await a.clone().text());assert.equal(b.status,201,await b.clone().text());
 const body=await a.json();assert.deepEqual(await b.json(),body);
 assert.deepEqual(body.savedDates,['2020-01-12','2020-01-13']);assert.equal(body.workdayUnits,1.5);
 assert.equal(await count(),n+2);
 const one=(await day('2020-01-12')).find(row=>row.employeeId===employee);
 const two=(await day('2020-01-13')).find(row=>row.employeeId===employee);
 assert.deepEqual([one.status,one.isOpen,one.shopId,one.workdayType],['work',false,shop,'full']);
 assert.deepEqual([two.status,two.isOpen,two.shopId,two.workdayType],['work',false,otherShop,'half']);
 assert.ok((await day('2020-01-12')).some(row=>row.employeeId===other));
 assert.equal((await submit(make(date('2020-01-16')),key)).status,409);
});
test('late conflicts, invalid shops, and a second batch on the same day cannot create partial or duplicate work',async()=>{
 const n=await count();
 assert.deepEqual((await (await preview(['2020-01-16','2020-01-17'])).json()).issues,[]);
 await owner.query(`INSERT INTO stock_operational.employee_timesheets(id,"employeeId","shopId",status,"createdAt","updatedAt")
 VALUES('WORK-LATE','WORK-LOG-A','work-log-shop-b','leave','2020-01-17T01:00:00Z','2020-01-17T02:00:00Z')`);
 const conflict=await submit(make(date('2020-01-16'),date('2020-01-17')));
 assert.equal(conflict.status,409);
 assert.deepEqual((await conflict.json()).issues,[{date:'2020-01-17',code:'leave'}]);
 const invalid=await submit(make(date('2020-01-16'),date('2020-01-18','missing-shop')));
 assert.equal(invalid.status,409);
 assert.deepEqual((await invalid.json()).issues,[{date:'2020-01-18',code:'shop-unavailable'}]);
 assert.equal(await count(),n+1);assert.deepEqual(await day('2020-01-16'),[]);
 const concurrent=await Promise.all([submit(make(date('2020-01-18'))),submit(make(date('2020-01-18')))]);
 assert.deepEqual(concurrent.map(res=>res.status).sort(),[201,409]);assert.equal(await count(),n+2);
});
test('database failure on a later row rolls back the earlier insert and normal work and leave still behave as before',async()=>{
 const n=await count(), key=crypto.randomUUID();
 await owner.query(`ALTER TABLE stock_operational.employee_timesheets ADD CONSTRAINT work_log_disposable_test_check CHECK ("shopId"<>'work-log-shop-rollback')`);
 try {
  const failed=await submit(make(date('2020-01-20'),date('2020-01-21','work-log-shop-rollback')),key);
  assert.ok([500,503].includes(failed.status),await failed.clone().text());
  assert.equal(await count(),n);assert.deepEqual(await day('2020-01-20'),[]);
 } finally { await owner.query('ALTER TABLE stock_operational.employee_timesheets DROP CONSTRAINT work_log_disposable_test_check'); }
 const retry=await submit(make(date('2020-01-20'),date('2020-01-21','work-log-shop-rollback')),key);
 assert.equal(retry.status,201,await retry.clone().text());assert.equal(await count(),n+2);
 const a=await submit({date:'2020-01-23',employeeId:employee,shopId:shop,status:'work',workdayType:'full'});
 const b=await submit({date:'2020-01-24',employeeId:employee,shopId:shop,status:'leave'});
 assert.equal(a.status,201,await a.clone().text());assert.equal(b.status,201,await b.clone().text());
 assert.equal((await a.json()).timesheet.isOpen,true);
 assert.equal((await b.json()).timesheet.status,'leave');assert.equal((await day('2020-01-24'))[0].isOpen,false);
});
