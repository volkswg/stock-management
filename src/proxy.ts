import {NextRequest,NextResponse} from 'next/server';
import {WORK_LOG_MODE} from './modules/hr/work-log-contracts';
import {parseWorkLogBatch,parseWorkLogSelection} from './modules/hr/work-log-input';
import {workLogUatEnabled,workLogUatEmployees,workLogUatShopIds} from './composition/work-log-uat';

// Preview-only server bridge behind the existing Vercel Authentication perimeter.
// The staging bearer remains server-side; ordinary staging/production auth is unchanged.
export async function proxy(request:NextRequest){
 const workLogs=workLogUatEnabled();
 if(!workLogs&&process.env.STOCK_UAT_HOSTED_BROWSER!=='reviewed-preview-product-uat-v1')return NextResponse.next();
 const host=process.env.VERCEL_URL,token=process.env.STOCK_STAGING_AUTH_TOKEN;
 let database:URL;try{database=new URL(process.env.STOCK_DATABASE_URL||'');}catch{return NextResponse.json({error:'UAT target is unavailable.'},{status:503});}
 const ref='orjnazrothkdgmzlsuto';
 if(process.env.VERCEL!=='1'||process.env.VERCEL_ENV!=='preview'||!host||!/^stock-management-[a-z0-9]+-volkswgs-projects\.vercel\.app$/.test(host)||
    process.env.STOCK_STAGING_ENABLED!=='true'||process.env.STOCK_PRODUCTION_ENABLED==='true'||process.env.STOCK_PRODUCTION_RELEASE_JSON||
    process.env.STOCK_TARGET_ISOLATION_ID!=='160669bd-2f6f-4490-9259-bada5a1d02c4'||!token||token.length<48||
    database.hostname!=='aws-0-ap-northeast-1.pooler.supabase.com'||database.port!=='5432'||database.pathname!=='/postgres'||database.search||database.hash||
    decodeURIComponent(database.username)!=='stock_uat_runtime_20261122.'+ref||request.nextUrl.hostname!==host||request.headers.get('host')!==host){
  return NextResponse.json({error:'UAT target is unavailable.'},{status:503});
 }
 const path=request.nextUrl.pathname,method=request.method;
 if(workLogs){
  const params=request.nextUrl.searchParams;
  const summary=path==='/api/employees/timesheets/summary';
  const attendance=path==='/api/employees/timesheets'&&params.get('mode')===WORK_LOG_MODE;
  const isFixture=(id:string)=>workLogUatEmployees.some(employee=>employee.id===id);
  let allowed=summary&&method==='GET';
  if(attendance&&method==='GET'){
   const selection=parseWorkLogSelection(params.get('employeeId'),params.getAll('date'));
   allowed=!!selection&&isFixture(selection.employeeId);
  }
  if(path==='/api/employees/timesheets'&&method==='POST'&&request.headers.get('origin')==='https://'+host&&
    /^work-logs:[a-f0-9-]{36}$/.test(request.headers.get('idempotency-key')||'')){
   const batch=parseWorkLogBatch(await request.clone().json().catch(()=>null));
   allowed=!!batch&&isFixture(batch.employeeId)&&batch.dates.every(row=>workLogUatShopIds.has(row.shopId));
  }
  if(!allowed)return NextResponse.json({error:'Only synthetic multi-date work logs are enabled in this UAT.'},{status:405});
  const headers=new Headers(request.headers);headers.set('authorization','Bearer '+token);
  return NextResponse.next({request:{headers}});
 }
 // Only synthetic movement fixtures can post from this UAT preview.
 const transferPath=/^\/api\/movements\/UAT-TRANSFER-[A-Z0-9-]+\/items\/UAT-TRANSFER-[A-Z0-9-]+\/stock-transfer$/.test(path);
 const read=['GET','HEAD'].includes(method)&&(transferPath||/^(\/api\/orders(?:\/[^/]+)?|\/api\/shipments(?:\/[^/]+)?|\/api\/movements(?:\/[^/]+)?|\/api\/products(?:\/[1-9][0-9]*(?:\/(?:stock|inventory))?)?|\/api\/orders\/[^/]+\/items\/[^/]+\/product|\/api\/orders\/[^/]+\/receiving|\/api\/stock\/locations)$/.test(path));
 const write=(method==='PATCH'&&path==='/api/movements/UAT-TRANSFER-DRAFT')||(method==='POST'&&transferPath)||(method==='POST'&&/^\/api\/orders\/[^/]+\/items\/[^/]+\/product$/.test(path))||(['PATCH','DELETE'].includes(method)&&/^\/api\/products\/[1-9][0-9]*$/.test(path))||
  (method==='PATCH'&&/^\/api\/orders\/[^/]+\/items(?:\/[^/]+)?$/.test(path))||
  (method==='POST'&&/^(\/api\/orders\/[^/]+\/receiving|\/api\/stock\/locations)$/.test(path));
 if(!read&&!write)return NextResponse.json({error:'External integrations and unrelated operations are disabled in product UAT.'},{status:405});
 if(write&&request.headers.has('origin')&&request.headers.get('origin')!=='https://'+host)return NextResponse.json({error:'Use this UAT deployment directly.'},{status:403});
 const headers=new Headers(request.headers);headers.set('authorization','Bearer '+token);
 return NextResponse.next({request:{headers}});
}
export const config={matcher:'/api/:path*'};
