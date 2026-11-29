/* eslint-disable @typescript-eslint/no-require-imports -- Owned localhost synthetic targets only. */
const assert=require('node:assert/strict'),fs=require('node:fs');
exports.configureTestLocations=async owner=>{
 assert.equal(new URL(process.env.STOCK_DATABASE_URL).hostname,'127.0.0.1');
 const identity=(await owner.query('SELECT isolation_id::text,purpose FROM stock_operational.environment')).rows[0];assert.equal(identity.purpose,'isolated-staging');assert.notEqual(identity.isolation_id,'349b9289-f684-4ec5-ac22-924b2be1946b');
 await owner.query("SELECT set_config('stock.stock_locations_install','reviewed-stock-locations-v1',false),set_config('stock.expected_isolation_id',$1,false),set_config('stock.expected_revision',(SELECT value::text FROM stock_operational.revision),false)",[identity.isolation_id]);
 if(!(await owner.query("SELECT to_regclass('stock_operational.stock_locations') IS NOT NULL installed")).rows[0].installed) await owner.query(fs.readFileSync('supabase/migrations/20261129070649_stock_locations_foundation.sql','utf8'));
 if(!(await owner.query("SELECT to_regclass('stock_operational.movement_location_settings') IS NOT NULL installed")).rows[0].installed){
  await owner.query("SELECT set_config('stock.movement_locations_install','reviewed-movement-locations-v1',false),set_config('stock.expected_isolation_id',$1,false),set_config('stock.expected_revision',(SELECT value::text FROM stock_operational.revision),false)",[identity.isolation_id]);await owner.query(fs.readFileSync('supabase/migrations/20261129070651_movement_stock_location_ids.sql','utf8'));
 }
 if(!(await owner.query("SELECT EXISTS(SELECT FROM pg_attribute WHERE attrelid='stock_operational.stock_locations'::regclass AND attname='type' AND NOT attisdropped) installed")).rows[0].installed){
  await owner.query("SELECT set_config('stock.location_type_install','reviewed-location-type-enum-v1',false),set_config('stock.expected_isolation_id',$1,false),set_config('stock.expected_revision',(SELECT value::text FROM stock_operational.revision),false)",[identity.isolation_id]);await owner.query(fs.readFileSync('supabase/migrations/20261129084056_stock_location_type_enum.sql','utf8'));
 }
 await owner.query(`INSERT INTO stock_operational.stock_locations(name,type) SELECT 'Synthetic default warehouse','warehouse' WHERE NOT EXISTS(SELECT FROM stock_operational.movement_location_settings);
 INSERT INTO stock_operational.movement_location_settings(singleton,"defaultSourceLocationId") SELECT true,id FROM stock_operational.stock_locations WHERE name='Synthetic default warehouse' ON CONFLICT(singleton) DO NOTHING;
 INSERT INTO stock_operational.stock_locations(name,type,"shopId") SELECT left(s.name,70)||' ['||left(md5(s.id),12)||']','shop',s.id FROM stock_operational.shops s WHERE s."deletedAt" IS NULL AND NOT EXISTS(SELECT FROM stock_operational.stock_locations l WHERE l."shopId"=s.id);`);
};
