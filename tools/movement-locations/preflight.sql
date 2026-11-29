-- Read-only report. Save output privately; do not post shop/session mappings to GitHub.
BEGIN READ ONLY;
SET LOCAL statement_timeout='15s';
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) AND purpose=current_setting('stock.expected_purpose',true) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/(to_regclass('stock_operational.stock_locations') IS NOT NULL)::int;
SELECT json_build_object(
 'isolationId',(SELECT isolation_id::text FROM stock_operational.environment WHERE singleton),
 'purpose',(SELECT purpose FROM stock_operational.environment WHERE singleton),
 'revision',(SELECT value::text FROM stock_operational.revision WHERE singleton),
 'sourceLabels',(SELECT coalesce(json_agg(x),'[]'::json) FROM (SELECT "fromLocation" label,count(*) records FROM stock_operational.movement_details GROUP BY "fromLocation" ORDER BY "fromLocation") x),
 'destinationShops',(SELECT coalesce(json_agg(x),'[]'::json) FROM (SELECT d."shopId",s.name,count(*) records FROM stock_operational.movement_details d LEFT JOIN stock_operational.shops s ON s.id=d."shopId" GROUP BY d."shopId",s.name ORDER BY d."shopId")x),
 'locations',(SELECT coalesce(json_agg(x),'[]'::json) FROM (SELECT id::text,name,type,"shopId","deletedAt" IS NOT NULL deleted FROM stock_operational.stock_locations ORDER BY id)x),
 'activeSessions',(SELECT count(*) FROM stock_operational.user_state WHERE flowname='MovementCreate' AND "deletedAt" IS NULL AND state IS DISTINCT FROM 'complete')
);
COMMIT;
