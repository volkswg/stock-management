/* eslint-disable @typescript-eslint/no-require-imports -- Synthetic localhost PostgreSQL, real owner adapters and fake providers only. */
require('../../tests/helpers/postgres-runtime.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{Client}=require('pg');
const {transaction,currentTransaction,closePool}=require('../../src/infrastructure/persistence/postgres/database.ts');
const inventory=require('../../src/modules/inventory/server.ts'),locationSql=require('../../src/modules/inventory/infrastructure/postgres/movement-locations.ts');
const endpoint=new URL(process.env.STOCK_DATABASE_URL);assert.equal(endpoint.hostname,'127.0.0.1');endpoint.username='postgres';endpoint.password='';const owner=new Client({connectionString:endpoint.toString()});
const install=fs.readFileSync(fs.readdirSync('supabase/migrations').map(n=>'supabase/migrations/'+n).find(n=>n.endsWith('_stock_location_type_enum.sql')),'utf8'),rollback=fs.readFileSync('tools/location-type/rollback.sql','utf8');
global.fetch=()=>{throw Error('Real providers forbidden');};
const scalar=async q=>Object.values((await owner.query(q)).rows[0])[0];
const reject=async q=>{await assert.rejects(owner.query(q));await owner.query('ROLLBACK');};
async function settings(){await owner.query("SELECT set_config('stock.location_type_install','reviewed-location-type-enum-v1',false),set_config('stock.location_type_rollback','reviewed-location-type-text-v1',false),set_config('stock.expected_isolation_id',isolation_id::text,false) FROM stock_operational.environment;SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision;");}
async function snapshot(){
 const tableNames=(await owner.query("SELECT tablename FROM pg_tables WHERE schemaname='stock_operational' ORDER BY tablename")).rows.map(r=>r.tablename),tables=[];
 for(const name of tableNames){assert.match(name,/^[a-z_]+$/);tables.push({name,rows:(await owner.query(`SELECT CASE WHEN '${name}'='stock_locations' AND to_jsonb(t)?'type' THEN (to_jsonb(t)-'type')||jsonb_build_object('kind',to_jsonb(t)->'type') ELSE to_jsonb(t) END j FROM stock_operational."${name}" t ORDER BY to_jsonb(t)::text COLLATE "C"`)).rows.map(r=>r.j)});}
 return{tables,sequence:(await owner.query('SELECT last_value,is_called FROM stock_operational.stock_locations_id_seq')).rows,acl:(await owner.query("SELECT relacl::text,relrowsecurity FROM pg_class WHERE oid='stock_operational.stock_locations'::regclass")).rows,columns:(await owner.query("SELECT CASE WHEN attname='type' THEN 'kind' ELSE attname END name,attacl::text,attnum,attnotnull,attidentity,attgenerated FROM pg_attribute WHERE attrelid='stock_operational.stock_locations'::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum")).rows,policies:(await owner.query("SELECT policyname,roles,cmd,qual,with_check FROM pg_policies WHERE tablename='stock_locations' ORDER BY policyname")).rows};
}
let originalConstraints;
test.before(async()=>{await owner.connect();assert.equal(await scalar('SELECT purpose FROM stock_operational.environment'),'isolated-staging');assert.equal(await scalar('SELECT isolation_id::text FROM stock_operational.environment'),process.env.STOCK_TARGET_ISOLATION_ID);originalConstraints=(await owner.query("SELECT conname,pg_get_constraintdef(oid) def FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass ORDER BY conname")).rows;});
test.after(async()=>{await closePool();await owner.end();});
test('opt-in, exact target/revision, production approval and atomic late-failure guards',async()=>{
 const before=await snapshot();await reject(install);await settings();await owner.query("SET stock.expected_isolation_id='00000000-0000-0000-0000-000000000000'");await reject(install);await settings();await owner.query("SET stock.expected_revision='-1'");await reject(install);await settings();await owner.query("UPDATE stock_operational.environment SET purpose='production'");await reject(install);await owner.query("UPDATE stock_operational.environment SET purpose='isolated-staging'");await settings();await reject(install.replace('COMMIT;','SELECT 1/0;COMMIT;'));assert.deepEqual(await snapshot(),before);assert.equal(await scalar("SELECT to_regtype('stock_operational.stock_location_type') IS NULL"),true);
});
test('populated forward conversion preserves data, IDs, references, revisions, sequence, RLS and grants',async()=>{
 const before=await snapshot();await settings();await owner.query(install);assert.deepEqual(await snapshot(),before);
 assert.equal(await scalar("SELECT count(*)::int FROM pg_attribute WHERE attrelid='stock_operational.stock_locations'::regclass AND attname='type' AND atttypid='stock_operational.stock_location_type'::regtype AND attnotnull AND NOT attisdropped"),1);assert.equal(await scalar("SELECT EXISTS(SELECT FROM pg_attribute WHERE attrelid='stock_operational.stock_locations'::regclass AND attname='kind' AND NOT attisdropped)"),false);
 assert.deepEqual(await scalar("SELECT array_agg(enumlabel::text ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid='stock_operational.stock_location_type'::regtype"),['shop','warehouse']);await reject(install);assert.deepEqual(await snapshot(),before);
});
test('runtime binds enum strings and real movement source/destination/lock adapters use type',async()=>{
 assert.equal(await scalar("SELECT has_type_privilege('stock_runtime','stock_operational.stock_location_type','USAGE') AND NOT has_type_privilege('anon','stock_operational.stock_location_type','USAGE') AND NOT has_type_privilege('authenticated','stock_operational.stock_location_type','USAGE')"),true);
 const source=await transaction(false,()=>inventory.readMovementSource());assert.ok(source);
 const target=(await owner.query('SELECT id::text,"shopId" FROM stock_operational.stock_locations WHERE type=\'shop\' AND "deletedAt" IS NULL ORDER BY id LIMIT 1')).rows[0];assert.ok(target);assert.equal((await transaction(false,()=>inventory.readMovementDestination(target.shopId))).id,target.id);await transaction(true,()=>locationSql.lockMovementLocations(source.id,target.id,target.shopId));
 const row=await transaction(true,async()=> (await currentTransaction().query('INSERT INTO stock_operational.stock_locations(name,type) VALUES($1,$2) RETURNING id::text,name,type',['Enum runtime warehouse','warehouse'])).rows[0]);assert.equal(row.type,'warehouse');
 // Same parameterized shape used by the pending receiving adapter; API DTO kind stays a string alias.
 const alias=await transaction(false,async()=> (await currentTransaction().query('SELECT id::text,name,type AS kind FROM stock_operational.stock_locations WHERE id=$1',[row.id])).rows[0]);assert.equal(alias.kind,'warehouse');
 for(const value of ['invalid','WAREHOUSE',' warehouse '])await assert.rejects(owner.query('INSERT INTO stock_operational.stock_locations(name,type) VALUES($1,$2)',['Invalid enum '+value,value]),e=>e.code==='22P02');
 await assert.rejects(transaction(true,()=>currentTransaction().query('INSERT INTO stock_operational.stock_locations(name,type) VALUES($1,$2)',['Invalid runtime enum','invalid'])));assert.equal(await scalar("SELECT count(*)::int FROM stock_operational.stock_locations WHERE name='Invalid runtime enum'"),0);
 await assert.rejects(owner.query('INSERT INTO stock_operational.stock_locations(name,type,"shopId") VALUES($1,$2,$3)',['Wrong binding','warehouse',target.shopId]),e=>e.code==='23514');assert.equal(await scalar("SELECT has_column_privilege('stock_runtime','stock_operational.stock_locations','type','UPDATE')"),false);
});
test('populated rollback is atomic, refuses external enum consumers and restores exact original checks',async()=>{
 await settings();const before=await snapshot();await reject(rollback.replace('COMMIT;','SELECT 1/0;COMMIT;'));assert.deepEqual(await snapshot(),before);
 await owner.query('CREATE TABLE stock_operational.local_enum_dependency(value stock_operational.stock_location_type)');await settings();await reject(rollback);await owner.query('DROP TABLE stock_operational.local_enum_dependency');assert.deepEqual(await snapshot(),before);
 await settings();await owner.query(rollback);assert.deepEqual(await snapshot(),before);assert.equal(await scalar("SELECT to_regtype('stock_operational.stock_location_type') IS NULL"),true);assert.deepEqual((await owner.query("SELECT conname,pg_get_constraintdef(oid) def FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass ORDER BY conname")).rows,originalConstraints);
 await settings();await owner.query(install); // Leave current layout for independent dump/restore.
});
