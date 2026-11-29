-- Exact schema inverse on a freshly verified/frozen target; retains all location rows and references.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(835107242);
SELECT 1/coalesce(current_setting('stock.location_type_rollback',true)='reviewed-location-type-text-v1',false)::int;
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) AND (purpose='isolated-staging' OR (purpose='production' AND current_setting('stock.location_type_production',true)='reviewed-production-location-type-v1')) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/coalesce((SELECT value::text=current_setting('stock.expected_revision',true) FROM stock_operational.revision WHERE singleton),false)::int;
LOCK TABLE stock_operational.stock_locations IN ACCESS EXCLUSIVE MODE;
SELECT 1/coalesce((SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder)=ARRAY['shop','warehouse'] FROM pg_enum e WHERE e.enumtypid=to_regtype('stock_operational.stock_location_type')),false)::int;
CREATE TEMP TABLE location_type_contract(type stock_operational.stock_location_type NOT NULL,"shopId" text,
 CHECK(type IN ('warehouse','shop')),
 CHECK((type='warehouse' AND "shopId" IS NULL) OR (type='shop' AND "shopId" IS NOT NULL))
) ON COMMIT DROP;
DO $conversion$
DECLARE kind_number smallint; value_check text; binding_check text; r text;
BEGIN
 SELECT attnum INTO kind_number FROM pg_attribute WHERE attrelid='stock_operational.stock_locations'::regclass AND attname='type' AND atttypid='stock_operational.stock_location_type'::regtype AND attnotnull AND NOT atthasdef AND attgenerated='' AND attidentity='' AND NOT attisdropped;
 IF kind_number IS NULL OR EXISTS(SELECT FROM pg_attribute WHERE attrelid='stock_operational.stock_locations'::regclass AND attname='kind' AND attnum>0 AND NOT attisdropped) THEN RAISE EXCEPTION 'Unexpected location type column layout'; END IF;
 IF (SELECT array_agg(pg_get_expr(conbin,conrelid) ORDER BY pg_get_expr(conbin,conrelid)) FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass AND contype='c' AND kind_number=ANY(conkey))
 IS DISTINCT FROM (SELECT array_agg(pg_get_expr(conbin,conrelid) ORDER BY pg_get_expr(conbin,conrelid)) FROM pg_constraint WHERE conrelid='pg_temp.location_type_contract'::regclass AND contype='c')
 OR EXISTS(SELECT FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass AND NOT convalidated)
 THEN RAISE EXCEPTION 'Unexpected location category checks'; END IF;
 SELECT conname INTO STRICT value_check FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass AND contype='c' AND conkey=ARRAY[kind_number]::smallint[];
 SELECT conname INTO STRICT binding_check FROM pg_constraint WHERE conrelid='stock_operational.stock_locations'::regclass AND contype='c' AND kind_number=ANY(conkey) AND cardinality(conkey)=2;
 EXECUTE format('ALTER TABLE stock_operational.stock_locations DROP CONSTRAINT %I,DROP CONSTRAINT %I',value_check,binding_check);
 ALTER TABLE stock_operational.stock_locations ALTER COLUMN type TYPE text USING type::text;
 ALTER TABLE stock_operational.stock_locations RENAME COLUMN type TO kind;
 EXECUTE format('ALTER TABLE stock_operational.stock_locations ADD CONSTRAINT %I CHECK(kind IN (''warehouse'',''shop'')),ADD CONSTRAINT %I CHECK((kind=''warehouse'' AND "shopId" IS NULL) OR (kind=''shop'' AND "shopId" IS NOT NULL))',value_check,binding_check);
 -- The temporary validator itself depends on the enum; external consumers must not.
 DROP TABLE pg_temp.location_type_contract;
 DROP TYPE stock_operational.stock_location_type RESTRICT;
END $conversion$;
COMMIT;
