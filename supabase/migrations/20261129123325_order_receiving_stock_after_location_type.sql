-- Operator-gated additive install. No historical receipts, locations or stock are inferred.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT 1/coalesce(current_setting('stock.receiving_install',true)='reviewed-order-receiving-v1',false)::int;
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/coalesce((SELECT value::text=current_setting('stock.expected_revision',true) FROM stock_operational.revision WHERE singleton),false)::int;
SELECT 1/coalesce((SELECT purpose='isolated-staging' OR (purpose='production' AND current_setting('stock.receiving_production_release',true)='reviewed-order-receiving-production-v1') FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/(to_regclass('stock_operational.products') IS NOT NULL AND to_regclass('stock_operational.order_stock_entries') IS NULL)::int;

-- Require the shared location layout released by PRs #115 and #116.
SELECT 1/(EXISTS(
 SELECT FROM pg_attribute
 WHERE attrelid=to_regclass('stock_operational.stock_locations')
   AND attname='type' AND attnotnull AND NOT attisdropped
   AND atttypid=to_regtype('stock_operational.stock_location_type')
 ) AND NOT EXISTS(
 SELECT FROM pg_attribute
 WHERE attrelid=to_regclass('stock_operational.stock_locations') AND attname='kind' AND NOT attisdropped
 ))::int;
-- Receiving owns only its two ledger tables, never the location foundation.
CREATE TABLE stock_operational.order_stock_reconciliations (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK(id>0),
 "orderId" text NOT NULL REFERENCES stock_operational.orders(id) ON DELETE RESTRICT,
 note text NOT NULL DEFAULT '' CHECK(length(note)<=1000),
 "createdAt" timestamptz NOT NULL DEFAULT now() CHECK(isfinite("createdAt")),
 "createdBy" text NOT NULL DEFAULT 'web'
);
CREATE INDEX order_stock_reconciliations_order ON stock_operational.order_stock_reconciliations("orderId",id);
CREATE TABLE stock_operational.order_stock_entries (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK(id>0),
 "reconciliationId" bigint NOT NULL REFERENCES stock_operational.order_stock_reconciliations(id) ON DELETE RESTRICT,
 "orderItemId" bigint NOT NULL REFERENCES stock_operational.order_items(id) ON DELETE RESTRICT,
 "productId" bigint NOT NULL REFERENCES stock_operational.products(id) ON DELETE RESTRICT,
 "locationId" bigint NOT NULL REFERENCES stock_operational.stock_locations(id) ON DELETE RESTRICT,
 previous bigint NOT NULL CHECK(previous BETWEEN 0 AND 9007199254740991),
 quantity bigint NOT NULL CHECK(quantity BETWEEN 0 AND 9007199254740991),
 delta bigint NOT NULL CHECK(delta<>0 AND delta=quantity-previous),
 UNIQUE("reconciliationId","orderItemId")
);
CREATE INDEX order_stock_entries_item ON stock_operational.order_stock_entries("orderItemId",id DESC);
CREATE INDEX order_stock_entries_product ON stock_operational.order_stock_entries("productId",id DESC);
CREATE INDEX order_stock_entries_location ON stock_operational.order_stock_entries("locationId");
DO $$DECLARE relation text; r text; BEGIN
 FOREACH relation IN ARRAY ARRAY['order_stock_reconciliations','order_stock_entries'] LOOP
  EXECUTE format('ALTER TABLE stock_operational.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('REVOKE ALL ON stock_operational.%I FROM PUBLIC,anon,authenticated,stock_runtime',relation);
  EXECUTE format('GRANT SELECT ON stock_operational.%I TO stock_runtime',relation);
  EXECUTE format('CREATE POLICY receiving_read ON stock_operational.%I FOR SELECT TO stock_runtime USING(true)',relation);
  EXECUTE format('CREATE POLICY receiving_insert ON stock_operational.%I FOR INSERT TO stock_runtime WITH CHECK(true)',relation);
  EXECUTE format('CREATE TRIGGER advance_revision AFTER INSERT ON stock_operational.%I FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision()',relation);
  EXECUTE format('REVOKE ALL ON SEQUENCE stock_operational.%I FROM PUBLIC,anon,authenticated,stock_runtime',relation||'_id_seq');
  EXECUTE format('GRANT USAGE ON SEQUENCE stock_operational.%I TO stock_runtime',relation||'_id_seq');
  FOREACH r IN ARRAY ARRAY['stock_prod_reader','stock_prod_backup'] LOOP
   IF EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN
    EXECUTE format('GRANT SELECT ON stock_operational.%I TO %I',relation,r);
    EXECUTE format('CREATE POLICY %I ON stock_operational.%I FOR SELECT TO %I USING(true)',relation||'_'||r,relation,r);
    IF r='stock_prod_backup' THEN EXECUTE format('GRANT SELECT ON SEQUENCE stock_operational.%I TO %I',relation||'_id_seq',r); END IF;
   END IF;
  END LOOP;
 END LOOP;
END$$;
GRANT INSERT("orderId",note) ON stock_operational.order_stock_reconciliations TO stock_runtime;
GRANT INSERT("reconciliationId","orderItemId","productId","locationId",previous,quantity,delta) ON stock_operational.order_stock_entries TO stock_runtime;
COMMIT;
