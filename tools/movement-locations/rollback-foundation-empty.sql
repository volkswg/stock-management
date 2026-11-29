-- Foundation inverse is deliberately separate from consumer rollbacks.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
SELECT pg_advisory_xact_lock(835107242);
SELECT 1/coalesce(current_setting('stock.stock_locations_rollback',true)='reviewed-empty-stock-locations-v1',false)::int;
SELECT 1/coalesce((SELECT purpose='isolated-staging' AND isolation_id::text=current_setting('stock.expected_isolation_id',true) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/(NOT EXISTS(SELECT FROM stock_operational.stock_locations))::int;
-- RESTRICT refuses any installed consumer, even if its rows are empty.
DROP TABLE stock_operational.stock_locations RESTRICT;
COMMIT;
