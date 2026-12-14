import {mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {selectHistoricalTests} from '../ci/historical-sheets-scope.mjs';
const args=process.argv.slice(2);
const scope=args.length===0?'all':args.length===1&&args[0]==='--postgres-release'?'postgres-release':
 args.length===1&&args[0]==='--sheets-history'?'sheets-history':args.length===1&&args[0]==='--current'?'current':null;
if(!scope)throw Error('Expected no arguments, --current, --postgres-release, or --sheets-history');
function run(command,args,cwd){
 const result=spawnSync(command,args,{cwd,env:{PATH:process.env.PATH,CI:'1'},stdio:'inherit'});
 if(result.status!==0)throw Error(`${command} exited ${result.status}`);
}
if(scope==='current')currentChecks();
else historicalChecks();

function historicalChecks(){
 const owned=mkdtempSync(join(tmpdir(),'stock-pre-native-'));
 try {
  run('python3',['tools/native-postgres/history-copy.py',owned]);
  console.log('Historical regression and type witnesses: pinned pre-native source (not current acceptance)');
  if(scope==='all')run('npm',['test'],owned);
  else run('node',['--test','--test-isolation=none',...selectHistoricalTests(readdirSync(join(owned,'tests')),scope)],owned);
  if(scope!=='sheets-history')run('npm',['run','typecheck'],owned);
  if(scope!=='sheets-history')currentChecks({historical:true});
 } finally {rmSync(owned,{recursive:true,force:true});}
}

function currentChecks({historical=false}={}){
 console.log('Current native PostgreSQL source checks');
 run('node',['--test','tests/native-postgres/movement-ai.test.cjs','tools/movement-ai-bridge.test.mjs','tools/movement-ai-photos.test.mjs']);
 run('node',['--test','tests/native-postgres/receiving.test.cjs']);
 run('node',['--test','tests/native-postgres/work-logs.test.cjs']);
 run('node',['--test','tests/native-postgres/receiving-ui.test.mjs']);
 run('node',['--test','tests/native-postgres/scoped-reads.test.cjs']);
 run('node',['--test','tests/native-postgres/scoped-order-pagination.test.mjs']);
 if(historical)run('node',['--test','tests/native-postgres/order-page-size.test.mjs','tests/native-postgres/order-list-pagination.test.mjs']);
 run('node',['--test','tests/native-postgres/order-quantity-comparison.test.mjs']);
 run('node',['--test','tools/cloud/workflow.test.mjs']);
 run('node',['--test','tests/native-postgres/order-seller.test.cjs','tests/native-postgres/order-seller-ui.test.mjs']);
 run('node',['--test','tests/native-postgres/movement-shop-ids.test.cjs']);
 run('node',['--test','tests/native-postgres/connection-pooling.test.cjs']);
 run('node',['--test','tests/native-postgres/product-catalogue.test.mjs','tests/native-postgres/product-uat-gateway.test.cjs','tests/native-postgres/product-catalogue-ui.test.mjs','tests/native-postgres/product-master-page.test.mjs']);
 run('node',['--test','tests/postgres-browser-keys.test.mjs']);
 run('node',['--test','tests/native-postgres/lean-sales.test.cjs']);
 run('node',['--test','tests/native-postgres/receipt-payments-jsonb.test.cjs']);
 run('node',['--test','tests/native-postgres/contracts.test.mjs']);
 run('node',['--test','tests/native-postgres/sales-naming.test.cjs']);
 run('node',['--test','tests/native-postgres/api-fields.test.cjs']);
 run('node',['--test','tests/native-postgres/wrapper-cleanup.test.cjs']);
 run('node',['--test','tests/native-postgres/order-detail-shipment.test.cjs']);
 run('node',['--test','tests/native-postgres/order-image-uploads.test.mjs']);
 run('node',['--test','tests/postgres-accounts.test.cjs']);
 run('node',['--test','tests/bill-identity.test.cjs']);
 run('node',['--test','tests/user-state-identity.test.cjs']);
 run('node',['--test','tests/item-identity.test.cjs']);
 run('node',['--test','tests/movement-reference-retirement.test.cjs']);
 run('python3',['-m','unittest','discover','-s','tools/migration','-p','test_loyverse_accounts.py']);
}
