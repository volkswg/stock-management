-- Operator-only, reviewed private mapping. Never infer products or stock quantities.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s';
SELECT pg_advisory_xact_lock(835107242);
SELECT 1/coalesce(current_setting('stock.movement_locations_backfill',true)='reviewed-movement-location-map-v1',false)::int;
SELECT 1/coalesce((SELECT isolation_id::text=current_setting('stock.expected_isolation_id',true) AND (purpose='isolated-staging' OR (purpose='production' AND current_setting('stock.movement_locations_production',true)='reviewed-production-movement-locations-v1')) FROM stock_operational.environment WHERE singleton),false)::int;
SELECT 1/coalesce((SELECT value::text=current_setting('stock.expected_revision',true) FROM stock_operational.revision WHERE singleton),false)::int;
LOCK TABLE stock_operational.stock_locations,stock_operational.movement_details,stock_operational.user_state,stock_operational.movement_location_settings IN ACCESS EXCLUSIVE MODE;
CREATE TEMP TABLE location_map_input ON COMMIT DROP AS SELECT current_setting('stock.movement_location_map')::jsonb value;
SELECT 1/(jsonb_typeof(value)='object' AND jsonb_typeof(value->'sources')='array' AND jsonb_typeof(value->'shops')='array' AND (value->>'defaultSourceLocationId') ~ '^[1-9][0-9]{0,18}$')::int FROM location_map_input;
CREATE TEMP TABLE source_map(label text PRIMARY KEY,location_id bigint NOT NULL) ON COMMIT DROP;
INSERT INTO source_map SELECT lower(btrim(x.label)),x."locationId"::bigint FROM location_map_input,jsonb_to_recordset(value->'sources') x(label text,"locationId" text);
CREATE TEMP TABLE destination_map(shop_id text PRIMARY KEY,location_id bigint NOT NULL UNIQUE) ON COMMIT DROP;
INSERT INTO destination_map SELECT x."shopId",x."locationId"::bigint FROM location_map_input,jsonb_to_recordset(value->'shops') x("shopId" text,"locationId" text);
SELECT 1/(NOT EXISTS(SELECT FROM source_map m LEFT JOIN stock_operational.stock_locations l ON l.id=m.location_id WHERE nullif(m.label,'') IS NULL OR l.id IS NULL OR l.type<>'warehouse' OR l."shopId" IS NOT NULL OR l."deletedAt" IS NOT NULL))::int;
SELECT 1/(NOT EXISTS(SELECT FROM destination_map m LEFT JOIN stock_operational.stock_locations l ON l.id=m.location_id WHERE l.id IS NULL OR l.type<>'shop' OR l."shopId" IS DISTINCT FROM m.shop_id OR l."deletedAt" IS NOT NULL))::int;
SELECT 1/(EXISTS(SELECT FROM stock_operational.stock_locations l,location_map_input i WHERE l.id=(i.value->>'defaultSourceLocationId')::bigint AND l.type='warehouse' AND l."shopId" IS NULL AND l."deletedAt" IS NULL))::int;
SELECT 1/(NOT EXISTS(SELECT FROM stock_operational.movement_location_settings s,location_map_input i WHERE s."defaultSourceLocationId"<>(i.value->>'defaultSourceLocationId')::bigint))::int;
-- Exact map required for every historical row; ambiguous/null destinations stop atomically.
SELECT 1/(NOT EXISTS(SELECT FROM stock_operational.movement_details d LEFT JOIN source_map s ON s.label=lower(btrim(d."fromLocation")) LEFT JOIN destination_map t ON t.shop_id=d."shopId" WHERE s.location_id IS NULL OR t.location_id IS NULL OR (d."fromLocationId" IS NOT NULL AND d."fromLocationId"<>s.location_id) OR (d."toLocationId" IS NOT NULL AND d."toLocationId"<>t.location_id)))::int;
-- Validate all active contexts before touching any record. Completed contexts are historical only.
DO $$DECLARE r record;BEGIN
 FOR r IN SELECT * FROM stock_operational.user_state WHERE flowname='MovementCreate' AND "deletedAt" IS NULL AND state IS DISTINCT FROM 'complete' LOOP
  IF jsonb_typeof(r.context) IS DISTINCT FROM 'object'
   OR EXISTS(SELECT FROM unnest(ARRAY['masterId','itemId','userId','startedAt','step','shop','quantity','remark','imageUrl','lastEventId']) k WHERE jsonb_typeof(r.context->k) IS DISTINCT FROM 'string')
   OR r.context->>'masterId' IS DISTINCT FROM r."referenceId" OR r.context->>'userId' IS DISTINCT FROM r."userId" OR r.context->>'step' IS DISTINCT FROM r.state
   OR r.state NOT IN ('shop','quantity','product_image','close_bag','bag_closed')
   OR (r.context ? 'fromLocationId' AND (jsonb_typeof(r.context->'fromLocationId') IS DISTINCT FROM 'string' OR r.context->>'fromLocationId' IS DISTINCT FROM (SELECT value->>'defaultSourceLocationId' FROM location_map_input)))
   OR (nullif(r.context->>'shop','') IS NOT NULL AND NOT EXISTS(SELECT FROM destination_map m WHERE m.shop_id=r.context->>'shopId'))
   OR (nullif(r.context->>'shop','') IS NULL AND (r.context ? 'shopId' OR r.context ? 'toLocationId'))
   OR (r.context ? 'toLocationId' AND NOT EXISTS(SELECT FROM destination_map m WHERE m.shop_id=r.context->>'shopId' AND m.location_id::text=r.context->>'toLocationId'))
  THEN RAISE EXCEPTION 'An active movement session needs explicit operator mapping';END IF;
 END LOOP;
END$$;
-- Existing master rows must agree with the reviewed source for their session.
SELECT 1/(NOT EXISTS(SELECT FROM stock_operational.user_state u JOIN stock_operational.movement_details d ON d."movementMasterId"=u."referenceId" JOIN source_map s ON s.label=lower(btrim(d."fromLocation")),location_map_input i WHERE u.flowname='MovementCreate' AND u."deletedAt" IS NULL AND u.state<>'complete' AND s.location_id<>(i.value->>'defaultSourceLocationId')::bigint))::int;
INSERT INTO stock_operational.movement_location_settings(singleton,"defaultSourceLocationId") SELECT true,(value->>'defaultSourceLocationId')::bigint FROM location_map_input ON CONFLICT(singleton) DO NOTHING;
-- Preserve all original business fields, timestamps, row/global revisions and command receipts.
ALTER TABLE stock_operational.movement_details DISABLE TRIGGER a_validate;
ALTER TABLE stock_operational.movement_details DISABLE TRIGGER advance_revision;
UPDATE stock_operational.movement_details d SET "fromLocationId"=s.location_id,"toLocationId"=t.location_id FROM source_map s,destination_map t WHERE s.label=lower(btrim(d."fromLocation")) AND t.shop_id=d."shopId" AND d."fromLocationId" IS NULL;
ALTER TABLE stock_operational.movement_details ENABLE TRIGGER a_validate;
ALTER TABLE stock_operational.movement_details ENABLE TRIGGER advance_revision;
ALTER TABLE stock_operational.user_state DISABLE TRIGGER a_validate;
ALTER TABLE stock_operational.user_state DISABLE TRIGGER advance_revision;
UPDATE stock_operational.user_state u SET context=u.context||jsonb_build_object('fromLocationId',i.value->>'defaultSourceLocationId','fromLocationName',l.name)||CASE WHEN nullif(u.context->>'shop','') IS NOT NULL THEN jsonb_build_object('toLocationId',(SELECT m.location_id::text FROM destination_map m WHERE m.shop_id=u.context->>'shopId')) ELSE '{}'::jsonb END FROM location_map_input i,stock_operational.stock_locations l WHERE l.id=(i.value->>'defaultSourceLocationId')::bigint AND u.flowname='MovementCreate' AND u."deletedAt" IS NULL AND u.state<>'complete' AND u.context->>'fromLocationId' IS NULL;
ALTER TABLE stock_operational.user_state ENABLE TRIGGER a_validate;
ALTER TABLE stock_operational.user_state ENABLE TRIGGER advance_revision;
COMMIT;
