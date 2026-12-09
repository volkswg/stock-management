/* eslint-disable @typescript-eslint/no-require-imports -- Isolated CJS loader must install the TypeScript require hook before loading actual owners. */
const sessionPrimitives=require('../../tests/helpers/native-line-primitives.cjs');
require('../../tests/helpers/postgres-runtime.cjs');
global.fetch=()=>{throw new Error('Live provider network is forbidden in synthetic PostgreSQL tests');};
const test=require('node:test');
const assert=require('node:assert/strict');
const {Pool,Client}=require('pg');
assert.equal(new URL(process.env.STOCK_DATABASE_URL).hostname,'127.0.0.1');
let loseNextCommit=false;
const originalQuery=Client.prototype.query;
Client.prototype.query=function(...args){
 const result=originalQuery.apply(this,args);
 return result?.catch?result.then(value=>{if(args[0]==='COMMIT'&&loseNextCommit){loseNextCommit=false;throw new Error('Synthetic lost COMMIT acknowledgement');}return value;}).catch(error=>{console.error('Synthetic SQL diagnostic:',error.code,error.message);throw error;}):result;
};
const {transaction,currentTransaction,requireMutation,closePool,PersistenceFailure}=require('../../src/infrastructure/persistence/postgres/database.ts');
const {executeCommand,hashIntent}=require('../../src/infrastructure/persistence/postgres/commands.ts');
const {withPersistence}=require('../../src/composition/postgres/route.ts');
const {createBusinessDatabase}=require('../../src/composition/postgres/service.ts');
const orders=require('../../src/modules/orders/server.ts');
const shipments=require('../../src/modules/shipments/server.ts');
const inventory=require('../../src/modules/inventory/server.ts');
const hr=require('../../src/modules/hr/server.ts');
const payroll=require('../../src/modules/hr/payroll-server.ts');
const expenses=require('../../src/modules/expenses/server.ts');
const sales=require('../../src/modules/sales/server.ts');
const line=require('../../src/modules/line-workflows/server.ts');
const service=createBusinessDatabase();
const auth={Authorization:`Bearer ${process.env.STOCK_STAGING_AUTH_TOKEN}`};
const request=(key,body={},method='POST')=>new Request('https://example.test/api/synthetic',{method,headers:{...auth,'Idempotency-Key':key,'content-type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body)});
let sequence=0;
async function command(run){return executeCommand('synthetic',`operation-${++sequence}`,hashIntent(sequence),async()=>{try{return await run();}catch(error){console.error('Synthetic application diagnostic:',error);throw error;}});}

test.after(closePool);

let shopId,categoryId,employeeId;

test('raw-image retries compare exact bytes and media type through the actual PostgreSQL command journal',async()=>{
 const {collisionPngPair}=require('../migration/local-write/binary-fixtures.cjs'),crypto=require('node:crypto');
 const [firstBytes,changedBytes]=collisionPngPair();let executions=0;
 const handler=withPersistence(async req=>{
  executions++;
  return Response.json({sha256:crypto.createHash('sha256').update(Buffer.from(await req.arrayBuffer())).digest('hex'),executions});
 });
 const image=(key,body=firstBytes,type='image/png')=>new Request('https://example.test/api/raw-image-synthetic',{method:'PATCH',headers:{...auth,'Idempotency-Key':key,'content-type':type},body});
 const key='WT_raw_image_pg_'+crypto.randomUUID(),nextKey='WT_raw_image_pg_'+crypto.randomUUID();
 const first=await handler(image(key)),firstBody=await first.text();assert.equal(first.status,200);
 const before=await transaction(false,async()=>(await currentTransaction().query('SELECT intent,response,state FROM stock_operational.commands WHERE actor=$1 AND kind=$2 AND key=$3',['isolated-staging','PATCH:/api/raw-image-synthetic',key])).rows);
 const replay=await handler(image(key));assert.equal(replay.status,200);assert.equal(await replay.text(),firstBody);assert.equal(replay.headers.get('x-stock-revision'),first.headers.get('x-stock-revision'));
 assert.equal((await handler(image(key,changedBytes))).status,409);
 assert.equal((await handler(image(key,firstBytes,'image/webp'))).status,409);assert.equal(executions,1);
 const after=await transaction(false,async()=>(await currentTransaction().query('SELECT intent,response,state FROM stock_operational.commands WHERE actor=$1 AND kind=$2 AND key=$3',['isolated-staging','PATCH:/api/raw-image-synthetic',key])).rows);
 assert.deepEqual(after,before);
 const fresh=await handler(image(nextKey,changedBytes));assert.equal(fresh.status,200);assert.notEqual(await fresh.text(),firstBody);assert.equal(executions,2);
 assert.equal(await (await handler(image(key))).text(),firstBody);
});

test('Orders, item/bill mappings, atomic rollback and preserved API records',async()=>{
 const created=await command(()=>orders.createOrder({storage:service,id:'order-valid',seller:'S',totalPrice:12.34,createdBy:'synthetic'}));
 assert.equal(created.totalPrice,12.34);
 await command(async()=>{
  await orders.createOrderItem({storage:service,orderId:created.id,imageUrl:'https://example.test/image',quoteQuantity:'3',createdBy:'synthetic'});
  await orders.createOrderBill({storage:service,orderId:created.id,imageUrl:'https://example.test/bill',createdBy:'synthetic'});
 });
 const listed=await transaction(false,()=>orders.listOrders({storage:service}));
 assert.equal(listed[0].id,created.id);
 await assert.rejects(command(async()=>{
  await orders.createOrder({storage:service,id:'rolled-back',totalPrice:99,createdBy:'synthetic'});
  throw new Error('synthetic interruption');
 }));
 await transaction(false,async()=>{assert.equal((await currentTransaction().query('SELECT count(*) FROM stock_operational.orders WHERE id=$1',['rolled-back'])).rows[0].count,'0');});
});

test('concurrent exact retries execute once and replay the original response, including after a lost caller acknowledgement',async()=>{
 let executions=0;
 const handler=withPersistence(async()=>{
  executions++;
  const order=await orders.createOrder({storage:service,totalPrice:88.01,createdBy:'synthetic'});
  return Response.json({order},{status:201});
 });
 const replies=await Promise.all(Array.from({length:8},()=>handler(request('same-operation-key',{price:88.01}))));
 const bodies=await Promise.all(replies.map(r=>r.json()));
 assert.ok(replies.every(r=>r.status===201));assert.equal(executions,1);
 assert.ok(bodies.every(b=>b.order.id===bodies[0].order.id));
 // Discard a completed response, as a caller would on connection loss.
 const replay=await handler(request('same-operation-key',{price:88.01}));
 assert.deepEqual(await replay.json(),bodies[0]);assert.equal(executions,1);
 const conflict=await handler(request('same-operation-key',{price:88.02}));assert.equal(conflict.status,409);
 const secondIntent=await handler(request('different-operation-key',{price:88.01}));assert.equal(secondIntent.status,201);assert.equal(executions,2);
});

test('handled HTTP failure rolls back all earlier writes; missing keys and auth fail before any application execution',async()=>{
 let ran=0;
 const handler=withPersistence(async()=>{ran++;await orders.createOrder({storage:service,id:'handled-failure',createdBy:'synthetic'});return Response.json({error:'synthetic'},{status:409});});
 assert.equal((await handler(request('handled-failure-key'))).status,409);
 await transaction(false,async()=>{assert.equal((await currentTransaction().query('SELECT count(*) FROM stock_operational.orders WHERE id=$1',['handled-failure'])).rows[0].count,'0');});
 assert.equal((await handler(new Request('https://example.test/api/synthetic',{method:'POST'}))).status,401);
 assert.equal((await handler(new Request('https://example.test/api/synthetic',{method:'POST',headers:auth}))).status,428);
 assert.equal(ran,1);
});

test('previously completed API snapshots replay byte-for-byte without rewriting retired response fields',async()=>{
 const snapshot={status:200,headers:[['content-type','application/json']],body:Buffer.from(JSON.stringify({records:[{movementId:'synthetic',purchaseDetailId:''}],expenses:[{id:'synthetic',accountId:'legacy',category:'Legacy'}]})).toString('base64')};
 const key='legacy-api-field-snapshot',intent=hashIntent({quantity:'5'});
 assert.deepEqual(await executeCommand('api-field-history',key,intent,async()=>snapshot),snapshot);
 const replay=await executeCommand('api-field-history',key,intent,async()=>assert.fail('Completed operation reexecuted'));
 assert.deepEqual(replay,snapshot);assert.equal(replay.body,snapshot.body);
});

test('Shipments create, link and read use existing business ports in one transaction',async()=>{
 const shipment=await command(()=>shipments.createShipment({storage:service,poNumber:'PO-synthetic',createdBy:'synthetic'}));
 const linked=await command(()=>shipments.linkOrderToShipment({storage:service,shipmentId:shipment.id,orderId:'order-valid',createdBy:'synthetic'}));
 assert.ok(linked);
 const result=await transaction(false,()=>shipments.listShipments({storage:service}));assert.equal(result[0].id,shipment.id);
 const {PostgresOrderDetailShipmentProjection}=require('../../src/modules/shipments/infrastructure/postgres/order-detail-shipment-projection.ts');
 const detail=await transaction(false,()=>orders.getOrderDetail({storage:service,orderId:'order-valid',shipmentProjection:new PostgresOrderDetailShipmentProjection(service)}));
 assert.equal(detail.shipmentId,shipment.id);assert.equal(detail.shipment.id,shipment.id);assert.equal(detail.shipment.poNumber,'PO-synthetic');
});

test('Shipment reassignment preserves history, retries exactly, and refuses stale or in-transit links',async()=>{
 const route=require('../../src/app/api/shipments/[id]/orders/route.ts').POST;
 const orderId='shipment-change-order';
 await command(()=>orders.createOrder({storage:service,id:orderId,seller:'Synthetic',totalPrice:1,createdBy:'synthetic'}));
 const make=poNumber=>command(()=>shipments.createShipment({storage:service,poNumber,createdBy:'synthetic'}));
 const original=await make('PO-MOVE-FROM'),next=await make('PO-MOVE-TO'),other=await make('PO-MOVE-OTHER');
 const post=(target,key,payload)=>route(new Request('https://example.test/api/shipments/'+target+'/orders',{
  method:'POST',headers:{...auth,'Idempotency-Key':key,'Content-Type':'application/json','x-stock-edit-protocol':'row-v1'},
  body:JSON.stringify({orderId,...payload}),
 }),{params:Promise.resolve({id:target})});
 const history=()=>transaction(false,async()=>(await currentTransaction().query(
  'SELECT id,"shipmentId","deletedAt" IS NULL AS active FROM stock_operational.shipment_orders WHERE "orderId"=$1 ORDER BY "createdAt",id',[orderId],
 )).rows);
 const initial=await post(original.id,'initial-shipment-edit',{});assert.equal(initial.status,201,await initial.clone().text());
 const first=(await initial.json()).shipmentOrder;
 assert.equal((await post(next.id,'shipment-old-format',{})).status,409);
 assert.equal((await post(next.id,'shipment-edit-invalid',{expectedShipmentId:null})).status,400);
 assert.equal((await post(next.id,'shipment-edit-stale',{expectedShipmentId:other.id})).status,409);
 assert.deepEqual(await history(),[{id:first.id,shipmentId:original.id,active:true}]);

 const edit={expectedShipmentId:original.id};
 loseNextCommit=true;
 const lost=await post(next.id,'shipment-edit-retry',edit);assert.equal(lost.status,503);
 const retry=await post(next.id,'shipment-edit-retry',edit);
 assert.equal(retry.status,201,await retry.clone().text());
 const second=(await retry.json()).shipmentOrder;
 assert.notEqual(second.id,first.id);assert.equal(second.shipmentId,next.id);
 assert.equal((await post(other.id,'shipment-edit-stale-after',{expectedShipmentId:original.id})).status,409);
 assert.deepEqual(await history(),[
  {id:first.id,shipmentId:original.id,active:false},{id:second.id,shipmentId:next.id,active:true},
 ]);

 const rejected=withPersistence(async()=>{
  await shipments.linkOrderToShipment({storage:service,shipmentId:other.id,orderId,createdBy:'synthetic',expectedShipmentId:next.id});
  return Response.json({error:'test rollback'},{status:409});
 });
 assert.equal((await rejected(request('shipment-edit-test-rollback'))).status,409);
 await command(async()=>{
  await service.shipments.update(await service.shipments.find(next.id),{status:'shipping',shippedAt:'2026-11-25T00:00:00.000Z',shippingFee:'1'});
 });
 const final=await post(other.id,'shipment-edit-source-shipped',{expectedShipmentId:next.id});
 assert.equal(final.status,409);assert.match((await final.json()).error,/draft or ready-to-ship/);
 assert.deepEqual((await history()).filter(x=>x.active),[{id:second.id,shipmentId:next.id,active:true}]);
 const {PostgresOrderDetailShipmentProjection}=require('../../src/modules/shipments/infrastructure/postgres/order-detail-shipment-projection.ts');
 const order=await transaction(false,()=>orders.getOrderDetail({storage:service,orderId,shipmentProjection:new PostgresOrderDetailShipmentProjection(service)}));
 assert.equal(order.shipment?.poNumber,'PO-MOVE-TO');
});

test('Expenses and shop configuration retain amounts, master mappings and soft-deletion history',async()=>{
 await command(async()=>{
  await expenses.saveExpenseMaster(service,'shops',{name:'Synthetic shop',active:true,loyverseAccountId:'account-synthetic'});
  await expenses.saveExpenseMaster(service,'categories',{name:'Synthetic category',active:true});
  shopId=(await expenses.listExpenseShops(service))[0].id;
  categoryId=(await expenses.listExpenseCategories(service))[0].id;
  const id=await expenses.saveExpense(service,{requestId:'00000000-0000-0000-0000-000000000001',month:'2026-11',expenseDate:'2026-11-01',scope:'SHOP',shopId,categoryId,name:'Synthetic expense',amount:12.34,note:''});
  const rows=await expenses.listExpenses({storage:service,year:'2026'});assert.equal(rows[0].amount,12.34);
 assert.ok(rows.every(row=>!Object.hasOwn(row,'accountId')&&!Object.hasOwn(row,'category')));
 const salesOwner=require('../../src/modules/sales/server.ts');
 const projected=salesOwner.projectProfitExpenses(rows.filter(row=>row.id===id),await expenses.listExpenseShops(service),await expenses.listExpenseCategories(service));
 assert.equal(projected[0].accountId,'account-synthetic');assert.equal(projected[0].category,'Synthetic category');
 const profit=await salesOwner.getProfitSummary({storage:service,year:'2026',accounts:[{id:'account-synthetic',shopName:'Synthetic shop'}],expenses:projected,costOverrides:[]});assert.equal(profit.totals.expenses,12.34);
  await expenses.removeExpense(service,id);assert.equal((await expenses.listExpenses({storage:service,year:'2026'})).length,0);
  assert.ok((await currentTransaction().query('SELECT "deletedAt" FROM stock_operational.expenses WHERE id=$1',[id])).rows[0].deletedAt);
 });
});

test('HR employee/compensation history and Bangkok attendance transitions',async()=>{
 await command(async()=>{
  const employee=await hr.createEmployee({storage:service,createdBy:'synthetic',input:{name:'Synthetic employee',phone:'',status:'active',hiredDate:'2020-01-01',terminatedDate:'',baseSalary:100,commission:0,compensationEffectiveFrom:'2020-01-01',compensationType:'daily',commissionType:'none',commissionBucketSales:0,commissionBucketAmount:0,commissionRoundupThreshold:0}});
  employeeId=employee.id;
  assert.equal(employee.compensation.baseSalary,100);
  const shift=await hr.clockInEmployee({storage:service,date:'2026-11-01',employeeId,shopId:'account-synthetic',workdayType:'half'});
  assert.ok(shift.id);
  await hr.clockOutEmployee({storage:service,timesheetId:shift.id});
  const entries=await hr.listEmployeeTimesheets({storage:service,date:'2026-11-01'});
  assert.equal(entries[0].employeeId,employeeId);assert.equal(entries[0].workdayType,'half');assert.equal(entries[0].isOpen,false);
  assert.equal(entries[0].shopId,'account-synthetic');assert.notEqual(entries[0].shopId,shopId);
  await hr.updateEmployee({storage:service,employeeId,input:{baseSalary:120,compensationEffectiveFrom:'2026-11-02'}});
  assert.equal((await hr.listEmployeeCompensations({storage:service})).length,2);
 });
});

test('Payroll payments replay safely and stale revisions fail without overwriting',async()=>{
 await command(async()=>{
  const input={requestId:'00000000-0000-0000-0000-000000000002',employeeId,shopId,paidDate:'2026-11-01',payrollMonth:'2026-11',paidAmount:10,reference:'synthetic',note:''};
  const readers={listEmployees:()=>hr.listEmployees({storage:service})},shops={listShops:()=>expenses.listExpenseShops(service)};
  const first=await payroll.createSalaryAdvance(service,input,readers,shops);
  const retry=await payroll.createSalaryAdvance(service,input,readers,shops);
  assert.equal(first.id,retry.id);assert.equal((await payroll.listSalaryAdvances(service)).length,1);
  await assert.rejects(payroll.transitionSalaryAdvance(service,{id:first.id,action:'cancel',updatedAt:'stale'}),/Refresh|changed/);
 });
});

test('Inventory movement transitions, retained deletion, counts and reversal totals',async()=>{
 const account={id:'account-synthetic',shopName:'Synthetic shop'};
 const setupUrl=new URL(process.env.STOCK_DATABASE_URL);setupUrl.username='postgres';setupUrl.password='';const setupOwner=new Client({connectionString:setupUrl.toString()});await setupOwner.connect();try{await require('../movement-locations/test-setup.cjs').configureTestLocations(setupOwner);}finally{await setupOwner.end();}
 await command(async()=>{
  const identity={masterId:'movement-synthetic',userId:'user',startedAt:'2026-11-01T01:00:00.000Z'};
  await inventory.synchronizeMovementJourney(service,identity);
  const source=await inventory.readMovementSource(),destination=await inventory.readMovementDestination(shopId);assert.ok(source&&destination);
  await inventory.appendMovementJourneyItem(service,()=>({shopId,fromLocationId:source.id,toLocationId:destination.id,id:'movement-item-synthetic',masterId:identity.masterId,shop:account.shopName,quantity:'3',remark:'',fromLocation:'',toLocation:'',imageUrl:'https://example.test/photo',status:'created',createdAt:identity.startedAt,updatedAt:identity.startedAt,stockCounted:true,isNewArrival:true}));
  await inventory.synchronizeMovementJourney(service,identity,true);
  const delivered=await inventory.markMovementDelivered({storage:service,movementMasterId:identity.masterId});assert.ok(delivered);
  const count=await inventory.saveMonthlyStockCount({account,storage:service,month:'2026-11',physicalCount:3,note:'',updatedBy:'synthetic'});assert.equal(count.physicalCount,3);
  const adjustment=await inventory.createStockAdjustment(service,[account],{requestId:'00000000-0000-0000-0000-000000000003',accountId:account.id,date:'2026-11-01',direction:'out',reason:'damage',quantity:1,itemDescription:'Synthetic item',photoUrl:'',note:'',notInLoyverse:true});
  await inventory.reverseStockAdjustment(service,{id:adjustment.id,note:'Synthetic reversal'});
  const totals=inventory.stockAdjustmentTotals(await inventory.listStockAdjustments(service),account.id,'2026-11');assert.equal(totals.adjustmentsOut,0);
  await inventory.deleteMovementItem({storage:service,movementId:'movement-item-synthetic',movementMasterId:identity.masterId});
  assert.equal((await inventory.getMovementItems({storage:service,movementMasterId:identity.masterId})).length,0);
 });
});

test('Loyverse receipt/items/payments/sync marker commit atomically and repeat sync preserves financial totals',async()=>{
 const receipt={receipt_number:'receipt-synthetic',receipt_type:'SALE',receipt_date:'2026-11-01T01:00:00.000Z',created_at:'2026-11-01T01:00:00.000Z',updated_at:'2026-11-01T01:00:00.000Z',total_money:12.34,total_tax:0,total_discount:0,line_items:[{id:'line-1',item_name:'Synthetic',quantity:2,price:6.17,gross_total_money:12.34,total_money:12.34,cost:1,cost_total:2}],payments:[{money_amount:12.34,name:'Cash'}]};
 let loads=0;
 const account={id:'account-synthetic',shopName:'Synthetic shop',service:{async getReceipts(){loads++;return [receipt];}}};
 const first=await command(()=>sales.syncLoyverseDailySales({storage:service,account,salesDate:'2026-11-01'}));assert.equal(first.outcome,'synced');
 const second=await command(()=>sales.syncLoyverseDailySales({storage:service,account,salesDate:'2026-11-01'}));assert.equal(second.outcome,'already_synced');assert.equal(loads,1);
 await transaction(false,async()=>{
  const raw=(await currentTransaction().query('SELECT "totalMoney"::text value FROM stock_operational.sales_receipts')).rows;assert.deepEqual(raw.map(r=>r.value),[null]);
  const report=await sales.getDailySales({storage:service,accountId:'account-synthetic',salesDate:'2026-11-01'});
  assert.equal(report.totals.netSales,12.34);assert.equal(report.totals.costOfGoods,2);assert.equal(report.paymentsByType[0].netPayments,12.34);
 });
});

test('LINE event idempotency survives regrouped redelivery; session clearing preserves historical identity',async()=>{
 const replies=[];
 const bot={sendReply:async(token,messages)=>{replies.push({token,messages});},downloadMessageContent:async()=>{throw new Error('not used');}};
 const args={lineBotService:bot,getStorage:()=>service,getGoogleDriveService:()=>undefined,getCreateMode:()=> 'quantity_photo',getPublicBaseUrl:()=> 'https://example.test'};
 const event={type:'message',webhookEventId:'line-event-synthetic-1',replyToken:'synthetic-token',timestamp:Date.parse('2026-11-01T01:00:00Z'),source:{type:'user',userId:'line-synthetic'},message:{id:'message-synthetic',type:'text',text:'create:order'}};
 await line.processLineWebhook({...args,events:[event]});
 await line.processLineWebhook({...args,events:[{...event,replyToken:'redelivery-token',deliveryContext:{isRedelivery:true}}]});
 assert.equal(replies.length,1);
 await command(async()=>{
  const session=await sessionPrimitives.findLatestUserState({storage:service,userId:'line-synthetic',flowname:'OrderCreate'});
  assert.ok(session,'actual create:order command must have created a workflow session');
  await sessionPrimitives.completeOrderTotalPrice({storage:service,orderId:session.referenceId,userStateId:session.id,userStateCreatedAt:session.createdAt,totalPrice:'25'});
  assert.equal(await sessionPrimitives.findLatestUserState({storage:service,userId:'line-synthetic',flowname:'OrderCreate'}),undefined);
  assert.equal((await currentTransaction().query('SELECT count(*) FROM stock_operational.orders WHERE "createdBy"=$1',['line-synthetic'])).rows[0].count,'1');
 });
 await transaction(false,async()=>{assert.equal((await currentTransaction().query('SELECT count(*) FROM stock_operational.commands WHERE kind=$1',['LINE'])).rows[0].count,'1');});
});

test('optional If-Match rejects stale views, while retry replay remains safe',async()=>{
 const reader=withPersistence(async()=>Response.json({ok:true}));
 const revision=(await reader(request('',{},'GET'))).headers.get('x-stock-revision');assert.ok(revision);
 const writer=withPersistence(async()=>{await orders.createOrder({storage:service,createdBy:'synthetic'});return Response.json({ok:true});});
 const a=request('revision-command-a');a.headers.set('If-Match',revision);assert.equal((await writer(a)).status,200);
 const b=request('revision-command-b');b.headers.set('If-Match',revision);assert.equal((await writer(b)).status,409);
});


test('Payroll calculation, immutable settlement snapshot and repeat settlement preserve exact pay',async()=>{
 await command(async()=>{
  const readers=hr.createHRPayrollReaders(service,{readSales:async()=>({shopSeries:[]})});
  const rows=await payroll.calculateEmployeePayroll({storage:service,month:'2026-11',readers});
  const row=rows.find(r=>r.employeeId===employeeId);assert.ok(row);
  assert.equal(row.basePay,60);assert.equal(row.advanceDeduction,10);assert.equal(row.totalPay,50);
  const input={employeeId,month:'2026-11',paidDate:'2026-11-08',reference:'Synthetic settlement',revision:payroll.payrollRevision(row)};
  const first=await payroll.settleEmployeePayroll(service,input,readers),again=await payroll.settleEmployeePayroll(service,input,readers);
  assert.equal(first.id,again.id);assert.equal(first.snapshot.totalPay,50);
  assert.equal((await payroll.listPayrollSettlements(service)).length,1);
 });
});

test('staging configuration cannot enable production writes and never falls back on failure',async()=>{
 const handler=withPersistence(async()=>{throw new Error('must not reach application');});
 const original=process.env.VERCEL_ENV;
 try{process.env.VERCEL_ENV='production';assert.equal((await handler(request('production-guard-key'))).status,503);}finally{if(original===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=original;}
 const prior=process.env.STOCK_DATABASE_URL;
 try{delete process.env.STOCK_DATABASE_URL;assert.equal((await handler(request('missing-config-key'))).status,503);}finally{process.env.STOCK_DATABASE_URL=prior;}
});


test('actual committed SQL followed by a lost COMMIT acknowledgement replays without a second mutation',async()=>{
 let executions=0;
 const run=()=>executeCommand('ambiguous-commit','ambiguous-commit-key',hashIntent({value:1}),async()=>{
  executions++;
  return orders.createOrder({storage:service,id:'ambiguous-commit-order',totalPrice:1,createdBy:'synthetic'});
 });
 loseNextCommit=true;
 await assert.rejects(run(),PersistenceFailure);
 const replay=await run();assert.equal(replay.id,'ambiguous-commit-order');assert.equal(executions,1);
});

test('actual Orders HTTP entrypoint selects PostgreSQL without Google credentials and replays its exact 201 body',async()=>{
 const route=require('../../src/app/api/orders/route.ts');
 const make=()=>new Request('https://example.test/api/orders',{method:'POST',headers:{...auth,'Idempotency-Key':'actual-order-route-key','content-type':'application/json'},body:JSON.stringify({seller:'HTTP synthetic',totalPrice:19.99})});
 const first=await route.POST(make()),again=await route.POST(make());
 assert.equal(first.status,201);assert.equal(again.status,201);assert.deepEqual(await first.json(),await again.json());
 const listed=await route.GET(new Request('https://example.test/api/orders',{headers:auth}));assert.equal(listed.status,200);
 const body=await listed.json();assert.ok(body.orders.some(o=>o.seller==='HTTP synthetic'));assert.equal(body.total,body.orders.length);
});

test('actual staging LINE HTTP still rejects an invalid signature before business persistence',async()=>{
 const route=require('../../src/app/api/line/webhook/route.ts');
 const result=await route.POST(new Request('https://example.test/api/line/webhook',{method:'POST',headers:{'x-line-signature':'invalid','content-type':'application/json'},body:JSON.stringify({events:[]})}));
 assert.equal(result.status,401);assert.deepEqual(await result.json(),{error:'Invalid LINE signature'});
});

test('wrong isolated-target metadata, destructive runtime SQL and immutable-history updates fail closed',async()=>{
 const previous=process.env.STOCK_TARGET_ISOLATION_ID;
 try{process.env.STOCK_TARGET_ISOLATION_ID='00000000-0000-0000-0000-000000000000';await assert.rejects(transaction(false,async()=>{}),PersistenceFailure);}finally{process.env.STOCK_TARGET_ISOLATION_ID=previous;}
 await assert.rejects(transaction(true,()=>requireMutation().query('DELETE FROM stock_operational.orders')),PersistenceFailure);
 await assert.rejects(transaction(true,()=>requireMutation().query('UPDATE stock_operational.payroll_settlements SET reference=$1',['forbidden'])),PersistenceFailure);
 await assert.rejects(transaction(true,()=>requireMutation().query('CREATE TABLE stock_operational.forbidden(id text)')),PersistenceFailure);
});
test('read-only requests enforce PostgreSQL READ ONLY and reject nested mutation upgrades',async()=>{
 await assert.rejects(transaction(false,()=>currentTransaction().query("INSERT INTO stock_operational.side_effects(key,state) VALUES('readonly-bypass','sending')")),PersistenceFailure);
 let ran=false;
 await assert.rejects(transaction(false,()=>transaction(true,async()=>{ran=true;})),PersistenceFailure);
 assert.equal(ran,false);
 await transaction(false,async()=>{
  assert.equal((await currentTransaction().query('SHOW transaction_read_only')).rows[0].transaction_read_only,'on');
  assert.equal((await currentTransaction().query("SELECT count(*) FROM stock_operational.side_effects WHERE key='readonly-bypass'")).rows[0].count,'0');
 });
});
test('spoofing the LINE URL cannot bypass ordinary handler authorization; no-content responses replay',async()=>{
 let ran=false;
 const handler=withPersistence(async()=>{ran=true;return Response.json({});});
 assert.equal((await handler(new Request('https://example.test/api/line/webhook',{method:'POST'}))).status,401);assert.equal(ran,false);
 const noContent=withPersistence(async()=>new Response(null,{status:204}));
 assert.equal((await noContent(request('no-content-command'))).status,204);
 assert.equal((await noContent(request('no-content-command'))).status,204);
});

test('failed LINE batches retain received/unprocessed image counters and stop before later events',async()=>{
 const event=index=>({type:'message',webhookEventId:`routing-failure-event-${index}`,replyToken:'synthetic',source:{type:'user',userId:'synthetic'},message:{id:`image-${index}`,type:'image'}});
 const notices=[];
 const input={events:[event(1),event(2)],lineBotService:{sendReply:async(token,messages)=>{notices.push({token,messages});},downloadMessageContent:async()=>{throw new Error('not used');}},getStorage:()=>{throw new Error('synthetic routing failure');},getGoogleDriveService:()=>undefined,getCreateMode:()=> 'quantity_photo',getPublicBaseUrl:()=> 'https://example.test'};
 const result=await line.processLineWebhook(input);
 assert.equal(result.movementFailed,true);assert.equal(result.imageCounts().received,2);assert.equal(result.imageCounts().unprocessed,1);assert.equal(result.imageCounts().failedBeforeRouting,1);
 assert.equal(notices.length,1);assert.match(notices[0].messages[0].text,/contact the operator before resending/);
 await line.processLineWebhook(input);assert.equal(notices.length,1,'A repeated failed event resent its notice');
 await transaction(false,async()=>{
  assert.equal((await currentTransaction().query("SELECT count(*)::int n FROM stock_operational.commands WHERE kind='LINE' AND key LIKE 'routing-failure-event-%'")).rows[0].n,0);
  assert.deepEqual((await currentTransaction().query("SELECT key,state FROM stock_operational.side_effects WHERE key LIKE 'LINE:routing-failure-event-%' ORDER BY key")).rows,[{key:'LINE:routing-failure-event-1:failure-reply',state:'done'}]);
 });
});

test('master name checks preserve existing JavaScript case semantics rather than imposing a database-locale identity',async()=>{
 await command(async()=>{
  const first=await expenses.saveExpenseMaster(service,'categories',{name:'İ',active:true});
  const second=await expenses.saveExpenseMaster(service,'categories',{name:'i',active:true});
  assert.notEqual(first,second);
  await assert.rejects(expenses.saveExpenseMaster(service,'categories',{name:' I ',active:true}),/already exists/);
 });
});

test('late asynchronous branches cannot write in autocommit after their request transaction rolls back',async()=>{
 let release,late;
 const gate=new Promise(resolve=>{release=resolve;});
 const handler=withPersistence(async()=>{
  const cached=currentTransaction();
  late=(async()=>{await gate;return cached.query("INSERT INTO stock_operational.orders(id) VALUES($1)",[JSON.stringify(['late-order','complete','Synthetic',1,'','','','','synthetic'])]);})();
  await orders.createOrder({storage:service,id:'early-failed-order',createdBy:'synthetic'});
  return Response.json({error:'synthetic failure'},{status:409});
 });
 assert.equal((await handler(request('late-asynchronous-key'))).status,409);
 const rejected=assert.rejects(late,PersistenceFailure);release();await rejected;
 await transaction(false,async()=>{assert.equal((await currentTransaction().query("SELECT count(*) FROM stock_operational.orders WHERE id IN ('late-order','early-failed-order')")).rows[0].count,'0');});
});
test('a coherent shared reader blocks an independent writer until its unit of work completes',async()=>{
 let release,ready,entered=false;
 const gate=new Promise(resolve=>{release=resolve;}),started=new Promise(resolve=>{ready=resolve;});
 const reader=transaction(false,async()=>{ready();await gate;});
 await started;
 const began=performance.now(),writer=transaction(true,async()=>{entered=true;});
 const observer=new Pool({connectionString:process.env.STOCK_DATABASE_URL});
 try{
  let waiting=false;
  for(let attempt=0;attempt<100;attempt++){
   waiting=(await observer.query('SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype=$1 AND objid=$2 AND NOT granted) AS waiting',['advisory',835107242])).rows[0].waiting;
   if(waiting)break;
   await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.equal(waiting,true);assert.equal(entered,false);
 }finally{release();await reader;await writer;await observer.end();}
 assert.equal(entered,true);console.log('Synthetic shared-reader writer wait ms:',Math.round(performance.now()-began));
});

test('audit-free revision is transactional and rejects legacy tokens',async()=>{
 const reader=withPersistence(async()=>Response.json({ok:true}));
 const revision=(await reader(request('',{},'GET'))).headers.get('x-stock-revision');
 assert.match(revision,/^"stock-v2-\d+"$/);
 const writer=withPersistence(async()=>{
  await currentTransaction().query('UPDATE stock_operational.orders SET remark=remark WHERE id=$1',['order-valid']);
  return Response.json({ok:true});
 });
 const stale=request('legacy-revision-key');stale.headers.set('If-Match','"stock-0"');
 assert.equal((await writer(stale)).status,409);
 await assert.rejects(command(async()=>{
  await currentTransaction().query('UPDATE stock_operational.orders SET remark=remark WHERE id=$1',['order-valid']);
  throw new Error('rollback revision');
 }));
 assert.equal((await reader(request('',{},'GET'))).headers.get('x-stock-revision'),revision);
 const fresh=request('new-revision-key');fresh.headers.set('If-Match',revision);
 const saved=await writer(fresh);assert.equal(saved.status,200);
 assert.notEqual(saved.headers.get('x-stock-revision'),revision);
 await transaction(false,async()=>{
  assert.equal((await currentTransaction().query("SELECT to_regclass('stock_operational.audit') AS audit")).rows[0].audit,null);
  assert.equal((await currentTransaction().query('SELECT count(*) FROM stock_operational.revision')).rows[0].count,'1');
 });
});

test('native cost-override deletion retains payload, repeats safely and permits a fresh active replacement',async()=>{
 const input={storage:service,accountId:'NP_COST_DELETE',month:'2026-11',averageItemCost:2.5,note:'retained',createdBy:'synthetic'};
 const first=await command(()=>sales.setSalesProfitCostOverride(input));
 assert.equal(await command(()=>sales.removeSalesProfitCostOverride(input)),true);
 assert.equal(await command(()=>sales.removeSalesProfitCostOverride(input)),false);
 const next=await command(()=>sales.setSalesProfitCostOverride({...input,averageItemCost:3}));assert.notEqual(next.id,first.id);
 await transaction(false,async()=>{
  const records=(await currentTransaction().query('SELECT id,"averageItemCost"::text,note,"deletedAt" FROM stock_operational.sales_profit_cost_overrides WHERE id IN ($1,$2)',[first.id,next.id])).rows;
  assert.ok(records.find(r=>r.id===first.id).deletedAt);assert.equal(records.find(r=>r.id===first.id).averageItemCost,'2.5');assert.equal(records.find(r=>r.id===first.id).note,'retained');assert.equal(records.find(r=>r.id===next.id).deletedAt,null);
 });
});

test('successive bulk quantity saves return fresh tokens without another GET and still reject concurrent edits', async () => {
 const {createHash}=require('node:crypto');
 const detail=require('../../src/app/api/orders/[id]/route.ts');
 const bulk=require('../../src/app/api/orders/[id]/items/route.ts');
 const id='repeat-quantity-edit',path='/api/orders/'+id,scope=path+'/items';
 const ctx={params:Promise.resolve({id})};
 await command(async()=>{
  await orders.createOrder({storage:service,id,createdBy:'synthetic'});
  for(const photo of ['a','b'])await orders.createOrderItem({storage:service,orderId:id,imageUrl:'https://example.invalid/'+photo,quoteQuantity:'1',createdBy:'synthetic'});
 });
 const headers={...auth,'x-stock-edit-protocol':'row-v1'};
 const viewed=await detail.GET(new Request('https://example.invalid'+path,{headers}),ctx);
 assert.equal(viewed.status,200);
 const original=await viewed.json();
 const [item,sibling]=original.order.productImages;
 const target=scope+'/'+item.id;
 const previous=original.stockEditRows.find(r=>r.scope===target);
 assert.ok(previous);
 const encode=r=>'"stock-batch-v1-'+createHash('sha256').update(JSON.stringify([[r.scope,r.token]])).digest('hex')+'"';
 const send=(fields,token,key=crypto.randomUUID())=>bulk.PATCH(new Request('https://example.invalid'+scope,{method:'PATCH',headers:{...headers,'content-type':'application/json','Idempotency-Key':key,'If-Match':encode(token),'x-stock-edit-scope':scope},body:JSON.stringify({items:[{id:item.id,...fields}]})}),ctx);
 const replayKey=crypto.randomUUID();
 const first=await send({quoteQuantity:8},previous,replayKey);
 assert.equal(first.status,200,await first.clone().text());
 const quoteBody=await first.text(),quote=JSON.parse(quoteBody);
 assert.equal(quote.items[0].quoteQuantity,'8');
 assert.deepEqual(quote.stockEditRows.map(r=>r.scope),[target]);
 assert.notEqual(quote.stockEditRows[0].token,previous.token);
 // A sibling can change while we edit this item; the quote response is our
 // only source for the second save's token, as in the live browser.
 await command(()=>orders.updateOrderItemProductCode({storage:service,orderId:id,orderItemId:sibling.id,productCode:'Unrelated edit'}));
 const next=await send({deliveredQuantity:6},quote.stockEditRows[0]);
 assert.equal(next.status,200,await next.clone().text());
 const delivered=await next.json();
 assert.equal(delivered.items[0].deliveredQuantity,'6');
 assert.deepEqual(delivered.stockEditRows.map(r=>r.scope),[target]);
 assert.notEqual(delivered.stockEditRows[0].token,quote.stockEditRows[0].token);
 // The successful body (including its original token) remains byte-for-byte
 // replayable, but a different operation using an older view must still fail.
 assert.equal(await (await send({quoteQuantity:8},previous,replayKey)).text(),quoteBody);
 const stale=await send({quoteQuantity:99},quote.stockEditRows[0]);
 assert.equal(stale.status,409);
 assert.equal((await stale.json()).code,'stock_revision_conflict');
 const final=await send({quoteQuantity:9},delivered.stockEditRows[0]);
 assert.equal(final.status,200,await final.clone().text());
 assert.equal((await final.json()).items[0].quoteQuantity,'9');
});
