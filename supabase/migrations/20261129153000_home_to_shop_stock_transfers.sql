-- Explicit opt-in. Never link existing movements or post existing stock.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(835107242);
SELECT 1/coalesce(current_setting('stock.transfer_install',true)='reviewed-home-to-shop-transfer-v1',false)::int;
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true)
 AND (purpose='isolated-staging' OR (purpose='production' AND current_setting('stock.transfer_production_release',true)='reviewed-home-to-shop-production-v1'))
 FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/coalesce((SELECT value::text=current_setting('stock.expected_revision',true) FROM stock_operational.revision WHERE singleton),false)::int;
SELECT 1/(to_regclass('stock_operational.order_stock_entries') IS NOT NULL
 AND to_regclass('stock_operational.order_stock_reconciliations') IS NOT NULL
 AND to_regclass('stock_operational.movement_location_settings') IS NOT NULL
 AND to_regtype('stock_operational.stock_location_type') IS NOT NULL
 AND to_regclass('stock_operational.stock_transfer_postings') IS NULL)::int;

-- Old apps do not read or write this column. No historical values are inferred.
ALTER TABLE stock_operational.movement_details
 ADD COLUMN "productId" bigint REFERENCES stock_operational.products(id) ON DELETE RESTRICT;
CREATE INDEX movement_details_product ON stock_operational.movement_details("productId") WHERE "productId" IS NOT NULL;
GRANT UPDATE("productId") ON stock_operational.movement_details TO stock_runtime;

-- One row is both legs of a transfer. Unlike two independent writes, a half
-- transfer cannot exist. A reversal is another row in the opposite direction.
CREATE TABLE stock_operational.stock_transfer_postings (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK(id>0),
 "movementItemId" text NOT NULL REFERENCES stock_operational.movement_details(id) ON DELETE RESTRICT,
 "productId" bigint NOT NULL REFERENCES stock_operational.products(id) ON DELETE RESTRICT,
 "fromLocationId" bigint NOT NULL REFERENCES stock_operational.stock_locations(id) ON DELETE RESTRICT,
 "toLocationId" bigint NOT NULL REFERENCES stock_operational.stock_locations(id) ON DELETE RESTRICT,
 quantity bigint NOT NULL CHECK(quantity BETWEEN 1 AND 9007199254740991),
 "reversesId" bigint UNIQUE REFERENCES stock_operational.stock_transfer_postings(id) ON DELETE RESTRICT,
 note text NOT NULL DEFAULT '' CHECK(length(note)<=1000),
 "createdAt" timestamptz NOT NULL DEFAULT now() CHECK(isfinite("createdAt")),
 CHECK("fromLocationId"<>"toLocationId"),
 CHECK("reversesId" IS NULL OR ("reversesId"<id AND btrim(note)<>''))
);
CREATE INDEX stock_transfer_postings_movement ON stock_operational.stock_transfer_postings("movementItemId",id DESC);
CREATE INDEX stock_transfer_postings_product ON stock_operational.stock_transfer_postings("productId",id DESC);
ALTER TABLE stock_operational.stock_transfer_postings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON stock_operational.stock_transfer_postings FROM PUBLIC,anon,authenticated,stock_runtime;
REVOKE ALL ON SEQUENCE stock_operational.stock_transfer_postings_id_seq FROM PUBLIC,anon,authenticated,stock_runtime;
GRANT SELECT ON stock_operational.stock_transfer_postings TO stock_runtime;
GRANT INSERT("movementItemId","productId","fromLocationId","toLocationId",quantity,"reversesId",note) ON stock_operational.stock_transfer_postings TO stock_runtime;
GRANT USAGE ON SEQUENCE stock_operational.stock_transfer_postings_id_seq TO stock_runtime;
CREATE POLICY transfer_read ON stock_operational.stock_transfer_postings FOR SELECT TO stock_runtime USING(true);
CREATE POLICY transfer_insert ON stock_operational.stock_transfer_postings FOR INSERT TO stock_runtime WITH CHECK(true);
DO $$DECLARE r text;BEGIN
 FOREACH r IN ARRAY ARRAY['stock_prod_reader','stock_prod_backup'] LOOP
  IF EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('GRANT SELECT ON stock_operational.stock_transfer_postings TO %I',r);
   EXECUTE format('CREATE POLICY %I ON stock_operational.stock_transfer_postings FOR SELECT TO %I USING(true)','transfer_'||r,r);
   IF r='stock_prod_backup' THEN EXECUTE format('GRANT SELECT ON SEQUENCE stock_operational.stock_transfer_postings_id_seq TO %I',r); END IF;
  END IF;
 END LOOP;
END$$;
CREATE TRIGGER advance_revision AFTER INSERT ON stock_operational.stock_transfer_postings
 FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

-- Cross-table guard. Posted stock facts cannot diverge from an edited or
-- archived movement item, including a direct editor. No new LINE behavior.
CREATE FUNCTION stock_operational.protect_posted_movement_stock() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
 BEGIN
  IF coalesce((SELECT "reversesId" IS NULL FROM stock_operational.stock_transfer_postings
    WHERE "movementItemId"=OLD.id ORDER BY id DESC LIMIT 1),false) THEN
   RAISE EXCEPTION 'Reverse the posted stock transfer before changing the movement stock fields.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END $$;
REVOKE ALL ON FUNCTION stock_operational.protect_posted_movement_stock() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION stock_operational.protect_posted_movement_stock() TO stock_runtime;
CREATE TRIGGER protect_posted_movement_stock
 BEFORE UPDATE OF "productId",quantity,"fromLocationId","toLocationId","deletedAt" ON stock_operational.movement_details FOR EACH ROW
 WHEN ((OLD."productId",OLD.quantity,OLD."fromLocationId",OLD."toLocationId",OLD."deletedAt")
   IS DISTINCT FROM (NEW."productId",NEW.quantity,NEW."fromLocationId",NEW."toLocationId",NEW."deletedAt"))
 EXECUTE FUNCTION stock_operational.protect_posted_movement_stock();
COMMIT;
