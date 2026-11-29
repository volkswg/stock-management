-- Additive compatibility stage; configure/backfill separately with reviewed IDs.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(835107242);
SELECT 1/coalesce(current_setting('stock.movement_locations_install',true)='reviewed-movement-locations-v1',false)::int;
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) AND (purpose='isolated-staging' OR (purpose='production' AND current_setting('stock.movement_locations_production',true)='reviewed-production-movement-locations-v1')) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/coalesce((SELECT value::text=current_setting('stock.expected_revision',true) FROM stock_operational.revision WHERE singleton),false)::int;
SELECT 1/(to_regclass('stock_operational.stock_locations') IS NOT NULL AND to_regclass('stock_operational.movement_location_settings') IS NULL)::int;
CREATE TABLE stock_operational.movement_location_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 "defaultSourceLocationId" bigint NOT NULL REFERENCES stock_operational.stock_locations(id) ON DELETE RESTRICT
);
ALTER TABLE stock_operational.movement_location_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON stock_operational.movement_location_settings FROM PUBLIC,anon,authenticated,stock_runtime;
GRANT SELECT ON stock_operational.movement_location_settings TO stock_runtime;
CREATE POLICY movement_location_read ON stock_operational.movement_location_settings FOR SELECT TO stock_runtime USING(true);
ALTER TABLE stock_operational.stock_locations ADD CONSTRAINT stock_locations_id_shop_key UNIQUE(id,"shopId");
ALTER TABLE stock_operational.movement_details
 ADD COLUMN "fromLocationId" bigint REFERENCES stock_operational.stock_locations(id) ON DELETE RESTRICT,
 ADD COLUMN "toLocationId" bigint,
 ADD CONSTRAINT movement_location_destination FOREIGN KEY("toLocationId","shopId") REFERENCES stock_operational.stock_locations(id,"shopId") ON DELETE RESTRICT,
 ADD CONSTRAINT movement_location_pair CHECK(("fromLocationId" IS NULL AND "toLocationId" IS NULL) OR ("fromLocationId" IS NOT NULL AND "toLocationId" IS NOT NULL AND "shopId" IS NOT NULL AND "fromLocationId"<>"toLocationId"));
CREATE INDEX movement_details_from_location ON stock_operational.movement_details("fromLocationId");
CREATE INDEX movement_details_to_location ON stock_operational.movement_details("toLocationId");
GRANT INSERT("fromLocationId","toLocationId") ON stock_operational.movement_details TO stock_runtime;
-- An existing table-level UPDATE would automatically cover the new identity
-- columns. Preserve its old-column capabilities as explicit grants instead.
DO $$DECLARE columns text;BEGIN
 IF has_table_privilege('stock_runtime','stock_operational.movement_details','UPDATE') THEN
  REVOKE UPDATE ON stock_operational.movement_details FROM stock_runtime;
  SELECT string_agg(format('%I',attname),',') INTO columns FROM pg_attribute WHERE attrelid='stock_operational.movement_details'::regclass AND attnum>0 AND NOT attisdropped AND attname NOT IN ('fromLocationId','toLocationId');
  EXECUTE 'GRANT UPDATE('||columns||') ON stock_operational.movement_details TO stock_runtime';
 END IF;
END$$;
SELECT 1/(NOT has_column_privilege('stock_runtime','stock_operational.movement_details','fromLocationId','UPDATE') AND NOT has_column_privilege('stock_runtime','stock_operational.movement_details','toLocationId','UPDATE'))::int;
-- Identities cannot be reassigned by a runtime quantity/remark edit.
DO $$DECLARE r text;BEGIN FOREACH r IN ARRAY ARRAY['stock_prod_reader','stock_prod_backup'] LOOP
 IF EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN
  EXECUTE format('GRANT SELECT ON stock_operational.movement_location_settings TO %I',r);
  EXECUTE format('CREATE POLICY %I ON stock_operational.movement_location_settings FOR SELECT TO %I USING(true)','movement_location_'||r,r);
 END IF;
END LOOP;END$$;
COMMIT;
