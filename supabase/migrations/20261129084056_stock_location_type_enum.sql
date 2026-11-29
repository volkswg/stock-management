-- Paired app/schema release: kind text becomes type enum; values and identities stay unchanged.
-- Applied historical migrations remain immutable. No UPDATE/INSERT or revision change.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(835107242);
SELECT 1/coalesce(current_setting('stock.location_type_install',true)='reviewed-location-type-enum-v1',false)::int;
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) AND (purpose='isolated-staging' OR (purpose='production' AND current_setting('stock.location_type_production',true)='reviewed-production-location-type-v1')) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/coalesce((SELECT value::text=current_setting('stock.expected_revision',true) FROM stock_operational.revision WHERE singleton),false)::int;
LOCK TABLE stock_operational.stock_locations IN ACCESS EXCLUSIVE MODE;
SELECT 1/(to_regtype('stock_operational.stock_location_type') IS NULL)::int;
CREATE TEMP TABLE location_type_contract(kind text NOT NULL,"shopId" text,
 CHECK(kind IN ('warehouse','shop')),
 CHECK((kind='warehouse' AND "shopId" IS NULL) OR (kind='shop' AND "shopId" IS NOT NULL))
) ON COMMIT DROP;
DO $conversion$
DECLARE kind_number smallint; value_check text; binding_check text; r text;
BEGIN
 SELECT attnum INTO kind_number FROM pg_attribute WHERE attrelid='stock_operational.stock_locations'::regclass AND attname='kind' AND atttypid='text'::regtype AND attnotnull AND NOT atthasdef AND attgenerated='' AND attidentity='' AND NOT attisdropped;
 IF kind_number IS NULL OR EXISTS(SELECT FROM pg_attribute WHERE attrelid='stock_operational.stock_locations'::regclass AND attname='type' AND attnum>0 AND NOT attisdropped) THEN RAISE EXCEPTION 'Unexpected location type column layout'; END IF;
 IF (SELECT array_agg(pg_get_expr(conbin,conrelid) ORDER BY pg_get_expr(conbin,conrelid)) FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass AND contype='c' AND kind_number=ANY(conkey))
 IS DISTINCT FROM (SELECT array_agg(pg_get_expr(conbin,conrelid) ORDER BY pg_get_expr(conbin,conrelid)) FROM pg_constraint WHERE conrelid='pg_temp.location_type_contract'::regclass AND contype='c')
 OR EXISTS(SELECT FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass AND NOT convalidated)
 THEN RAISE EXCEPTION 'Unexpected location category checks'; END IF;
 SELECT conname INTO STRICT value_check FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass AND contype='c' AND conkey=ARRAY[kind_number]::smallint[];
 SELECT conname INTO STRICT binding_check FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass AND contype='c' AND kind_number=ANY(conkey) AND cardinality(conkey)=2;
 -- Preserve text's previous category ordering for the two existing labels.
 CREATE TYPE stock_operational.stock_location_type AS ENUM ('shop','warehouse');
 REVOKE ALL ON TYPE stock_operational.stock_location_type FROM PUBLIC,anon,authenticated,stock_runtime;
 GRANT USAGE ON TYPE stock_operational.stock_location_type TO stock_runtime;
 FOREACH r IN ARRAY ARRAY['stock_prod_reader','stock_prod_backup'] LOOP
  IF EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN EXECUTE format('GRANT USAGE ON TYPE stock_operational.stock_location_type TO %I',r); END IF;
 END LOOP;
 EXECUTE format('ALTER TABLE stock_operational.stock_locations DROP CONSTRAINT %I,DROP CONSTRAINT %I',value_check,binding_check);
 ALTER TABLE stock_operational.stock_locations ALTER COLUMN kind TYPE stock_operational.stock_location_type USING kind::stock_operational.stock_location_type;
 ALTER TABLE stock_operational.stock_locations RENAME COLUMN kind TO type;
 EXECUTE format('ALTER TABLE stock_operational.stock_locations ADD CONSTRAINT %I CHECK(type IN (''warehouse'',''shop'')),ADD CONSTRAINT %I CHECK((type=''warehouse'' AND "shopId" IS NULL) OR (type=''shop'' AND "shopId" IS NOT NULL))',value_check,binding_check);
END $conversion$;
COMMIT;
