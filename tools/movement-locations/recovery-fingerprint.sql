BEGIN READ ONLY;
SELECT to_jsonb(t)::text FROM stock_operational.movement_location_settings t ORDER BY singleton;
SELECT to_jsonb(t)::text FROM stock_operational.stock_locations t ORDER BY id;
SELECT to_jsonb(t)::text FROM stock_operational.movement_details t ORDER BY id;
SELECT to_jsonb(t)::text FROM stock_operational.user_state t ORDER BY id;
SELECT last_value,is_called FROM stock_operational.stock_locations_id_seq;
SELECT conname,pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid IN ('stock_operational.movement_location_settings'::regclass,'stock_operational.stock_locations'::regclass,'stock_operational.movement_details'::regclass) ORDER BY conrelid::regclass::text,conname;
COMMIT;
