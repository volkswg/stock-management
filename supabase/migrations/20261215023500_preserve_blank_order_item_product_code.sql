BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
LOCK TABLE stock_operational.order_items IN SHARE ROW EXCLUSIVE MODE;

-- Preserve a deliberately cleared order-item code as text. Keep the same
-- shared write guard, identity/revision checks and other field normalization.
-- This changes no stored rows and keeps existing NULL codes valid.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'stock_operational.order_items'::regclass
      AND tgname = 'a_validate' AND NOT tgisinternal AND tgenabled = 'O'
      AND pg_catalog.pg_get_triggerdef(oid) IN (
        'CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.order_items FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write(''id'', ''id'', ''orderId'', ''imageUrl'', ''productCode'', ''createdBy'')',
        'CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.order_items FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write(''id'', ''id'', ''orderId'', ''imageUrl'', ''createdBy'')'
      )
  ) THEN
    RAISE EXCEPTION 'Unexpected order_items write guard; no trigger was changed';
  END IF;
END $$;

CREATE OR REPLACE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.order_items
FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'orderId', 'imageUrl', 'createdBy');

COMMIT;
