-- Shared foundation: independent of Product Master and order receiving.
-- Existing reviewed UAT locations are validated and adopted without data/ACL changes.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(835107242);
SELECT 1/coalesce(current_setting('stock.stock_locations_install',true)='reviewed-stock-locations-v1',false)::int;
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) AND (purpose='isolated-staging' OR (purpose='production' AND current_setting('stock.stock_locations_production',true)='reviewed-production-stock-locations-v1')) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/coalesce((SELECT value::text=current_setting('stock.expected_revision',true) FROM stock_operational.revision WHERE singleton),false)::int;
CREATE TEMP TABLE stock_location_shape (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK(id>0),
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 100),
 kind text NOT NULL CHECK(kind IN ('warehouse','shop')),
 "shopId" text,
 "createdAt" timestamptz NOT NULL DEFAULT now() CHECK(isfinite("createdAt")),
 "deletedAt" timestamptz CHECK("deletedAt" IS NULL OR isfinite("deletedAt")),
 CHECK((kind='warehouse' AND "shopId" IS NULL) OR (kind='shop' AND "shopId" IS NOT NULL))
) ON COMMIT DROP;
DO $foundation$
DECLARE relation oid; seq text; r text; permission text; col text;
BEGIN
 IF to_regclass('stock_operational.stock_locations') IS NULL THEN
  CREATE TABLE stock_operational.stock_locations (LIKE stock_location_shape INCLUDING ALL);
  ALTER TABLE stock_operational.stock_locations ADD FOREIGN KEY("shopId") REFERENCES stock_operational.shops(id) ON DELETE RESTRICT;
  CREATE UNIQUE INDEX stock_locations_name ON stock_operational.stock_locations(lower(name));
  CREATE UNIQUE INDEX stock_locations_shop ON stock_operational.stock_locations("shopId") WHERE "shopId" IS NOT NULL;
  ALTER TABLE stock_operational.stock_locations ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON stock_operational.stock_locations FROM PUBLIC,anon,authenticated,stock_runtime;
  GRANT SELECT ON stock_operational.stock_locations TO stock_runtime;
  GRANT INSERT(name,kind,"shopId"),UPDATE("deletedAt") ON stock_operational.stock_locations TO stock_runtime;
  CREATE POLICY stock_location_read ON stock_operational.stock_locations FOR SELECT TO stock_runtime USING(true);
  CREATE POLICY stock_location_insert ON stock_operational.stock_locations FOR INSERT TO stock_runtime WITH CHECK(true);
  CREATE POLICY stock_location_lock ON stock_operational.stock_locations FOR UPDATE TO stock_runtime USING(true) WITH CHECK(true);
  CREATE TRIGGER advance_revision AFTER INSERT ON stock_operational.stock_locations FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();
  REVOKE ALL ON SEQUENCE stock_operational.stock_locations_id_seq FROM PUBLIC,anon,authenticated,stock_runtime;
  GRANT USAGE ON SEQUENCE stock_operational.stock_locations_id_seq TO stock_runtime;
  FOREACH r IN ARRAY ARRAY['stock_prod_reader','stock_prod_backup'] LOOP
   IF EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN
    EXECUTE format('GRANT SELECT ON stock_operational.stock_locations TO %I',r);
    EXECUTE format('CREATE POLICY %I ON stock_operational.stock_locations FOR SELECT TO %I USING(true)','stock_locations_'||r,r);
    IF r='stock_prod_backup' THEN GRANT SELECT ON SEQUENCE stock_operational.stock_locations_id_seq TO stock_prod_backup; END IF;
   END IF;
  END LOOP;
 END IF;
 relation:='stock_operational.stock_locations'::regclass;
 -- Compare actual types, identity, defaults and constraints, independent of names.
 IF (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=relation AND a.attnum>0 AND NOT a.attisdropped)
 IS DISTINCT FROM (SELECT jsonb_agg(jsonb_build_array(a.attname,a.atttypid,a.atttypmod,a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid='stock_location_shape'::regclass AND a.attnum>0 AND NOT a.attisdropped)
 THEN RAISE EXCEPTION 'Unexpected stock location column layout'; END IF;
 IF (SELECT array_agg(pg_get_constraintdef(oid) ORDER BY pg_get_constraintdef(oid)) FROM pg_constraint WHERE conrelid=relation AND contype IN ('p','c'))
 IS DISTINCT FROM (SELECT array_agg(pg_get_constraintdef(oid) ORDER BY pg_get_constraintdef(oid)) FROM pg_constraint WHERE conrelid='stock_location_shape'::regclass AND contype IN ('p','c'))
 OR EXISTS(SELECT FROM pg_constraint WHERE conrelid=relation AND NOT convalidated)
 OR NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid=relation AND contype='f' AND pg_get_constraintdef(oid)='FOREIGN KEY ("shopId") REFERENCES stock_operational.shops(id) ON DELETE RESTRICT')
 THEN RAISE EXCEPTION 'Unexpected stock location constraints'; END IF;
 IF NOT EXISTS(SELECT FROM pg_index WHERE indrelid=relation AND indisunique AND indisvalid AND indisready AND pg_get_indexdef(indexrelid)='CREATE UNIQUE INDEX stock_locations_name ON stock_operational.stock_locations USING btree (lower(name))')
 OR NOT EXISTS(SELECT FROM pg_index WHERE indrelid=relation AND indisunique AND indisvalid AND indisready AND pg_get_indexdef(indexrelid)='CREATE UNIQUE INDEX stock_locations_shop ON stock_operational.stock_locations USING btree ("shopId") WHERE ("shopId" IS NOT NULL)')
 THEN RAISE EXCEPTION 'Unexpected stock location unique indexes'; END IF;
 IF NOT (SELECT relrowsecurity AND relkind='r' FROM pg_class WHERE oid=relation)
 OR NOT has_table_privilege('stock_runtime',relation,'SELECT')
 OR has_table_privilege('stock_runtime',relation,'DELETE,TRUNCATE')
 THEN RAISE EXCEPTION 'Unexpected stock location table permissions'; END IF;
 FOREACH col IN ARRAY ARRAY['id','name','kind','shopId','createdAt','deletedAt'] LOOP
  IF has_column_privilege('stock_runtime',relation,col,'INSERT') IS DISTINCT FROM (col IN ('name','kind','shopId'))
  OR has_column_privilege('stock_runtime',relation,col,'UPDATE') IS DISTINCT FROM (col='deletedAt')
  THEN RAISE EXCEPTION 'Unexpected stock location runtime column permissions'; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF has_column_privilege(r,relation,col,'SELECT,INSERT,UPDATE,REFERENCES') THEN RAISE EXCEPTION 'Unexpected public location access'; END IF;
  END LOOP;
 END LOOP;
 seq:=pg_get_serial_sequence('stock_operational.stock_locations','id');
 IF seq IS NULL OR NOT has_sequence_privilege('stock_runtime',seq,'USAGE') OR has_sequence_privilege('stock_runtime',seq,'SELECT,UPDATE') THEN RAISE EXCEPTION 'Unexpected location identity privileges'; END IF;
 FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
  IF has_sequence_privilege(r,seq,'USAGE,SELECT,UPDATE') OR has_table_privilege(r,relation,'DELETE,TRUNCATE,TRIGGER') THEN RAISE EXCEPTION 'Unexpected public location privileges'; END IF;
 END LOOP;
 FOREACH permission IN ARRAY ARRAY['r','a','w'] LOOP
  IF NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=relation AND polcmd=permission::"char" AND polpermissive AND (SELECT oid FROM pg_roles WHERE rolname='stock_runtime')=ANY(polroles) AND (permission='a' OR pg_get_expr(polqual,polrelid)='true') AND (permission='r' OR pg_get_expr(polwithcheck,polrelid)='true')) THEN RAISE EXCEPTION 'Missing location runtime policy'; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid=relation AND tgname='advance_revision' AND tgenabled='O' AND tgtype=4 AND tgfoid='stock_operational.advance_revision()'::regprocedure) THEN RAISE EXCEPTION 'Unexpected location revision trigger'; END IF;
END $foundation$;
COMMIT;
