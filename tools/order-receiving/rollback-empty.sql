-- Empty-only inverse. A populated ledger must be retained; app rollback is safe without dropping it.
BEGIN;
SET LOCAL lock_timeout='5s';
SELECT 1/coalesce(current_setting('stock.receiving_rollback',true)='reviewed-empty-receiving-rollback-v1',false)::int;
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/(NOT EXISTS(SELECT FROM stock_operational.order_stock_entries) AND NOT EXISTS(SELECT FROM stock_operational.order_stock_reconciliations))::int;
DROP TABLE stock_operational.order_stock_entries;
DROP TABLE stock_operational.order_stock_reconciliations;
-- Shared locations/settings/movement references are retained.
COMMIT;
