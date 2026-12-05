-- Operator-only; application installation does not run this file.
-- Set stock.expected_isolation_id and stock.movement_destination_edit='reviewed-v1'
-- in the same connection. Production additionally needs stock.movement_destination_production='approved-v1'.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(835107242);
SELECT 1 / COALESCE((SELECT isolation_id::text=current_setting('stock.expected_isolation_id', true)
 AND (purpose='isolated-staging' OR (purpose='production' AND current_setting('stock.movement_destination_production',true)='approved-v1'))
 FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1 / COALESCE((current_setting('stock.movement_destination_edit',true)='reviewed-v1'),false)::int;
SELECT 1 / (to_regclass('stock_operational.stock_transfer_postings') IS NOT NULL
 AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='stock_operational.movement_details'::regclass
  AND tgname='protect_posted_movement_stock' AND tgenabled='O')
 AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='stock_operational.movement_details'::regclass
  AND conname='movement_location_destination' AND convalidated)
 AND NOT has_column_privilege('stock_runtime','stock_operational.movement_details','fromLocationId','UPDATE'))::int;
-- No grant to the public or to browser API roles. No source-location write access.
GRANT UPDATE ("toLocationId") ON stock_operational.movement_details TO stock_runtime;
SELECT 1 / (NOT has_column_privilege('anon','stock_operational.movement_details','toLocationId','UPDATE')
 AND NOT has_column_privilege('authenticated','stock_operational.movement_details','toLocationId','UPDATE')
 AND NOT has_column_privilege('stock_runtime','stock_operational.movement_details','fromLocationId','UPDATE'))::int;
COMMIT;
-- Schema-only rollback after the app change is rolled back:
-- REVOKE UPDATE ("toLocationId") ON stock_operational.movement_details FROM stock_runtime;
