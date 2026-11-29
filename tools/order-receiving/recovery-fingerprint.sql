-- Supplement a full checkpoint with all receiving records and identity high-water marks.
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 'stock_locations',count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'')) FROM stock_operational.stock_locations t;
SELECT 'order_stock_reconciliations',count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'')) FROM stock_operational.order_stock_reconciliations t;
SELECT 'order_stock_entries',count(*),md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY id)::text,'')) FROM stock_operational.order_stock_entries t;
SELECT 'stock_locations_id_seq',last_value,is_called FROM stock_operational.stock_locations_id_seq;
SELECT 'order_stock_reconciliations_id_seq',last_value,is_called FROM stock_operational.order_stock_reconciliations_id_seq;
SELECT 'order_stock_entries_id_seq',last_value,is_called FROM stock_operational.order_stock_entries_id_seq;
SELECT c.relname,c.relrowsecurity,pg_get_constraintdef(k.oid) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_constraint k ON k.conrelid=c.oid WHERE n.nspname='stock_operational' AND c.relname IN ('stock_locations','order_stock_reconciliations','order_stock_entries') ORDER BY c.relname,k.conname;
