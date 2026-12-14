-- CI-only schema checkpoint. Generated with pg_dump --schema-only from an isolated synthetic restore.
-- Contains no records, deployment identities, passwords, or live credentials.
-- The routine runner installs the three released additive migrations after this checkpoint.
-- PostgreSQL database dump

-- Dumped from database version 17.7 (Debian 17.7-3.pgdg13+1)
-- Dumped by pg_dump version 17.7 (Debian 17.7-3.pgdg13+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

CREATE SCHEMA stock_configuration;

CREATE SCHEMA stock_migration;

CREATE SCHEMA stock_operational;

CREATE TYPE stock_operational.stock_location_type AS ENUM (
    'shop',
    'warehouse'
);

CREATE FUNCTION stock_configuration.touch_account_timestamp() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN NEW."updatedAt" := clock_timestamp(); RETURN NEW; END$$;

CREATE FUNCTION stock_migration.reject_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$ BEGIN RAISE EXCEPTION 'Import archive is immutable'; END $$;

CREATE FUNCTION stock_operational.advance_revision() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  UPDATE stock_operational.revision SET value=value+1 WHERE singleton;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing storage revision'; END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION stock_operational.bind_media_v1() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE shape jsonb := to_jsonb(NEW); previous jsonb; url text; ref uuid; ref_changed boolean; url_changed boolean; item stock_operational.media; location record;
BEGIN

 IF TG_NARGS=1 THEN
  ref:=(shape->>TG_ARGV[0])::uuid;
  IF ref IS NOT NULL THEN
   SELECT * INTO item FROM stock_operational.media WHERE id=ref FOR SHARE;
   IF NOT FOUND OR item."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'Missing or deleted media reference'; END IF;
  END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' THEN previous:=to_jsonb(OLD); END IF;
 url:=shape->>TG_ARGV[0]; ref:=(shape->>TG_ARGV[1])::uuid;
 ref_changed:=CASE WHEN TG_OP='INSERT' THEN ref IS NOT NULL ELSE (previous->>TG_ARGV[1]) IS DISTINCT FROM (shape->>TG_ARGV[1]) END;
 url_changed:=TG_OP='INSERT' OR (previous->>TG_ARGV[0]) IS DISTINCT FROM url;
 IF ref_changed THEN
  IF ref IS NULL THEN
   IF url_changed AND url IS NOT NULL THEN RAISE EXCEPTION 'Conflicting media reference and URL'; END IF;
   url:=NULL;
  ELSE
   SELECT * INTO item FROM stock_operational.media WHERE id=ref FOR SHARE;
   IF NOT FOUND OR item."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'Missing or deleted media reference'; END IF;
   IF url_changed AND url IS NOT NULL THEN
    SELECT * INTO location FROM stock_operational.media_location_v1(url);
    IF url<>item."sourceUrl" AND NOT(location.provider='google_drive' AND item.provider='google_drive' AND location.file_id=item."providerFileId") THEN RAISE EXCEPTION 'Conflicting media reference and URL'; END IF;
   ELSE url:=item."sourceUrl"; END IF;
  END IF;
 ELSIF url_changed OR ref IS NULL THEN
  IF url IS NULL OR url='' THEN ref:=NULL;
  ELSE
   -- Prefer a provider-confirmed location, including synthetic adapter fixtures.
   SELECT * INTO item FROM stock_operational.media WHERE md5("sourceUrl")=md5(url) AND "sourceUrl"=url FOR SHARE;
   IF FOUND THEN
    IF item."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'Referenced media is deleted'; END IF;
    ref:=item.id;
   ELSE
    SELECT * INTO location FROM stock_operational.media_location_v1(url);
    ref:=stock_operational.media_for_location_v1(location.provider,location.file_id,url);
   END IF;
  END IF;
 END IF;
 NEW:=jsonb_populate_record(NEW,jsonb_build_object(TG_ARGV[0],url,TG_ARGV[1],ref));
 RETURN NEW;
END $$;

CREATE FUNCTION stock_operational.created_at_timestamp(value text) RETURNS timestamp with time zone
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    SET "TimeZone" TO 'UTC'
    SET "DateStyle" TO 'ISO, YMD'
    AS $_$
BEGIN
  IF value ~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?)?(Z|[+-]\d{2}:?\d{2})$' THEN
    RETURN value::timestamptz;
  ELSIF value ~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?)?$' THEN
    RETURN value::timestamp AT TIME ZONE 'Asia/Bangkok';
  END IF;
  RETURN NULL;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_time_zone_displacement_value THEN
  RETURN NULL;
END $_$;

CREATE FUNCTION stock_operational.guard_media_v1() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.provider IS DISTINCT FROM OLD.provider OR NEW."providerFileId" IS DISTINCT FROM OLD."providerFileId" OR NEW."sourceUrl" IS DISTINCT FROM OLD."sourceUrl" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR OLD."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'Immutable media identity or deleted file'; END IF;
 IF NEW."deletedAt" IS NOT NULL AND (
EXISTS(SELECT FROM stock_operational.order_items WHERE "imageMediaId"=OLD.id)
 OR EXISTS(SELECT FROM stock_operational.order_bills WHERE "imageMediaId"=OLD.id)
 OR EXISTS(SELECT FROM stock_operational.movement_details WHERE "productImageMediaId"=OLD.id)
 OR EXISTS(SELECT FROM stock_operational.shipments WHERE "shippingBillMediaId"=OLD.id)
 OR EXISTS(SELECT FROM stock_operational.stock_adjustments WHERE "photoMediaId"=OLD.id)) THEN RAISE EXCEPTION 'Media still has business references'; END IF;
 NEW."updatedAt":=now();
 RETURN NEW;
END $$;

CREATE FUNCTION stock_operational.lexeme_mapping_contract_v1() RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE valid integer; lexemes integer; total integer;
BEGIN
 IF EXISTS(SELECT FROM pg_attribute WHERE attrelid='stock_operational.movement_details'::regclass AND attname='purchaseDetailId' AND NOT attisdropped) THEN RAISE EXCEPTION 'Retired movement reference is present'; END IF;
 PERFORM stock_operational.soft_delete_contract_v1();
 PERFORM stock_operational.media_record_contract_v1();
 SELECT count(*) INTO total FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace='stock_operational'::regnamespace AND NOT a.attisdropped AND a.attname IN ('business_cells','row_order','cell_kinds','created_at_instant');
 IF total<>0 THEN RAISE EXCEPTION 'Unsupported predecessor schema'; END IF;
 SELECT (SELECT count(*) FROM (VALUES ('orders','id','text'),('orders','status','text'),('orders','seller','text'),('orders','totalPrice','numeric'),('orders','remark','text'),('orders','createdAt','timestamp with time zone'),('orders','updatedAt','timestamp with time zone'),('orders','deletedAt','timestamp with time zone'),('orders','createdBy','text'),('orders','revision','bigint'),('order_items','id','bigint'),('order_items','orderId','text'),('order_items','quoteQuantity','numeric'),('order_items','deliveredQuantity','numeric'),('order_items','productCode','text'),('order_items','createdAt','timestamp with time zone'),('order_items','updatedAt','timestamp with time zone'),('order_items','deletedAt','timestamp with time zone'),('order_items','createdBy','text'),('order_items','revision','bigint'),('order_bills','id','bigint'),('order_bills','orderId','text'),('order_bills','createdAt','timestamp with time zone'),('order_bills','updatedAt','timestamp with time zone'),('order_bills','deletedAt','timestamp with time zone'),('order_bills','createdBy','text'),('order_bills','revision','bigint'),('shipments','id','text'),('shipments','status','text'),('shipments','carrier','text'),('shipments','poNumber','text'),('shipments','shippingFee','numeric'),('shipments','remark','text'),('shipments','shippedAt','text'),('shipments','deliveredAt','text'),('shipments','createdAt','timestamp with time zone'),('shipments','updatedAt','timestamp with time zone'),('shipments','deletedAt','timestamp with time zone'),('shipments','createdBy','text'),('shipments','revision','bigint'),('shipment_orders','id','text'),('shipment_orders','shipmentId','text'),('shipment_orders','orderId','text'),('shipment_orders','createdAt','timestamp with time zone'),('shipment_orders','updatedAt','timestamp with time zone'),('shipment_orders','deletedAt','timestamp with time zone'),('shipment_orders','createdBy','text'),('shipment_orders','revision','bigint'),('employees','id','text'),('employees','name','text'),('employees','phone','text'),('employees','status','text'),('employees','hiredDate','text'),('employees','terminatedDate','text'),('employees','createdAt','timestamp with time zone'),('employees','updatedAt','timestamp with time zone'),('employees','createdBy','text'),('employees','revision','bigint'),('employees','deletedAt','timestamp with time zone'),('employee_compensations','employeeId','text'),('employee_compensations','baseSalary','numeric'),('employee_compensations','commission','numeric'),('employee_compensations','createdAt','timestamp with time zone'),('employee_compensations','updatedAt','timestamp with time zone'),('employee_compensations','updatedBy','text'),('employee_compensations','effectiveFrom','text'),('employee_compensations','compensationType','text'),('employee_compensations','commissionType','text'),('employee_compensations','commissionBucketSales','numeric'),('employee_compensations','commissionBucketAmount','numeric'),('employee_compensations','commissionRoundupThreshold','numeric'),('employee_compensations','revision','bigint'),('employee_compensations','deletedAt','timestamp with time zone'),('employee_compensations','migration_id','text'),('employee_timesheets','id','text'),('employee_timesheets','employeeId','text'),('employee_timesheets','shopId','text'),('employee_timesheets','status','text'),('employee_timesheets','createdAt','timestamp with time zone'),('employee_timesheets','updatedAt','timestamp with time zone'),('employee_timesheets','workdayType','text'),('employee_timesheets','revision','bigint'),('employee_timesheets','deletedAt','timestamp with time zone'),('employee_advances','id','text'),('employee_advances','employeeId','text'),('employee_advances','shopId','text'),('employee_advances','requestedDate','text'),('employee_advances','payrollMonth','text'),('employee_advances','requestedAmount','numeric'),('employee_advances','paidAmount','numeric'),('employee_advances','status','text'),('employee_advances','paidDate','text'),('employee_advances','reference','text'),('employee_advances','note','text'),('employee_advances','createdAt','timestamp with time zone'),('employee_advances','updatedAt','timestamp with time zone'),('employee_advances','revision','bigint'),('employee_advances','deletedAt','timestamp with time zone'),('payroll_settlements','id','text'),('payroll_settlements','employeeId','text'),('payroll_settlements','month','text'),('payroll_settlements','paidDate','text'),('payroll_settlements','reference','text'),('payroll_settlements','createdAt','timestamp with time zone'),('payroll_settlements','snapshot','jsonb'),('payroll_settlements','revision','bigint'),('payroll_settlements','deletedAt','timestamp with time zone'),('expenses','id','text'),('expenses','month','text'),('expenses','expenseDate','text'),('expenses','shopId','text'),('expenses','scope','text'),('expenses','categoryId','text'),('expenses','name','text'),('expenses','amount','numeric'),('expenses','note','text'),('expenses','createdAt','timestamp with time zone'),('expenses','updatedAt','timestamp with time zone'),('expenses','createdBy','text'),('expenses','deletedAt','timestamp with time zone'),('expenses','revision','bigint'),('expense_categories','id','text'),('expense_categories','name','text'),('expense_categories','active','boolean'),('expense_categories','createdAt','timestamp with time zone'),('expense_categories','updatedAt','timestamp with time zone'),('expense_categories','revision','bigint'),('expense_categories','deletedAt','timestamp with time zone'),('shops','id','text'),('shops','name','text'),('shops','active','boolean'),('shops','loyverseAccountId','text'),('shops','createdAt','timestamp with time zone'),('shops','updatedAt','timestamp with time zone'),('shops','revision','bigint'),('shops','deletedAt','timestamp with time zone'),('sales_receipts','id','text'),('sales_receipts','salesDate','text'),('sales_receipts','accountId','text'),('sales_receipts','shopName','text'),('sales_receipts','receiptNumber','text'),('sales_receipts','receiptType','text'),('sales_receipts','refundFor','text'),('sales_receipts','order','text'),('sales_receipts','receiptDate','text'),('sales_receipts','createdAt','timestamp with time zone'),('sales_receipts','updatedAt','timestamp with time zone'),('sales_receipts','cancelledAt','text'),('sales_receipts','source','text'),('sales_receipts','storeId','text'),('sales_receipts','employeeId','text'),('sales_receipts','customerId','text'),('sales_receipts','posDeviceId','text'),('sales_receipts','diningOption','text'),('sales_receipts','totalMoney','numeric'),('sales_receipts','totalTax','numeric'),('sales_receipts','totalDiscount','numeric'),('sales_receipts','tip','numeric'),('sales_receipts','surcharge','numeric'),('sales_receipts','pointsEarned','numeric'),('sales_receipts','pointsDeducted','numeric'),('sales_receipts','syncedAt','text'),('sales_receipts','revision','bigint'),('sales_receipts','deletedAt','timestamp with time zone'),('sales_receipt_items','id','text'),('sales_receipt_items','receiptId','text'),('sales_receipt_items','lineItemId','text'),('sales_receipt_items','itemId','text'),('sales_receipt_items','variantId','text'),('sales_receipt_items','itemName','text'),('sales_receipt_items','variantName','text'),('sales_receipt_items','sku','text'),('sales_receipt_items','quantity','numeric'),('sales_receipt_items','price','numeric'),('sales_receipt_items','grossTotalMoney','numeric'),('sales_receipt_items','totalDiscount','numeric'),('sales_receipt_items','totalMoney','numeric'),('sales_receipt_items','cost','numeric'),('sales_receipt_items','costTotal','numeric'),('sales_receipt_items','taxes','numeric'),('sales_receipt_items','lineNote','text'),('sales_receipt_items','lineDiscountsJson','jsonb'),('sales_receipt_items','lineTaxesJson','jsonb'),('sales_receipt_items','lineModifiersJson','jsonb'),('sales_receipt_items','syncedAt','text'),('sales_receipt_items','createdAt','timestamp with time zone'),('sales_receipt_items','revision','bigint'),('sales_receipt_items','deletedAt','timestamp with time zone'),('sales_receipt_payments','id','text'),('sales_receipt_payments','receiptId','text'),('sales_receipt_payments','paymentIndex','bigint'),('sales_receipt_payments','paymentTypeId','text'),('sales_receipt_payments','paymentName','text'),('sales_receipt_payments','paymentType','text'),('sales_receipt_payments','moneyAmount','numeric'),('sales_receipt_payments','paidAt','text'),('sales_receipt_payments','paymentDetailsJson','jsonb'),('sales_receipt_payments','syncedAt','text'),('sales_receipt_payments','createdAt','timestamp with time zone'),('sales_receipt_payments','revision','bigint'),('sales_receipt_payments','deletedAt','timestamp with time zone'),('sales_receipt_syncs','id','text'),('sales_receipt_syncs','salesDate','text'),('sales_receipt_syncs','accountId','text'),('sales_receipt_syncs','shopName','text'),('sales_receipt_syncs','status','text'),('sales_receipt_syncs','receiptCount','bigint'),('sales_receipt_syncs','itemCount','bigint'),('sales_receipt_syncs','paymentCount','bigint'),('sales_receipt_syncs','syncedAt','text'),('sales_receipt_syncs','createdAt','timestamp with time zone'),('sales_receipt_syncs','revision','bigint'),('sales_receipt_syncs','deletedAt','timestamp with time zone'),('sales_profit_cost_overrides','id','text'),('sales_profit_cost_overrides','month','text'),('sales_profit_cost_overrides','accountId','text'),('sales_profit_cost_overrides','averageItemCost','numeric'),('sales_profit_cost_overrides','note','text'),('sales_profit_cost_overrides','createdAt','timestamp with time zone'),('sales_profit_cost_overrides','updatedAt','timestamp with time zone'),('sales_profit_cost_overrides','createdBy','text'),('sales_profit_cost_overrides','revision','bigint'),('sales_profit_cost_overrides','deletedAt','timestamp with time zone'),('stock_counts','id','text'),('stock_counts','month','text'),('stock_counts','accountId','text'),('stock_counts','shopName','text'),('stock_counts','physicalCount','numeric'),('stock_counts','note','text'),('stock_counts','countedAt','text'),('stock_counts','updatedAt','timestamp with time zone'),('stock_counts','updatedBy','text'),('stock_counts','createdAt','timestamp with time zone'),('stock_counts','revision','bigint'),('stock_counts','deletedAt','timestamp with time zone'),('stock_adjustments','id','text'),('stock_adjustments','accountId','text'),('stock_adjustments','shopName','text'),('stock_adjustments','date','text'),('stock_adjustments','direction','text'),('stock_adjustments','reason','text'),('stock_adjustments','employeeId','text'),('stock_adjustments','employeeName','text'),('stock_adjustments','quantity','numeric'),('stock_adjustments','itemDescription','text'),('stock_adjustments','note','text'),('stock_adjustments','reversesId','text'),('stock_adjustments','replacesId','text'),('stock_adjustments','createdAt','timestamp with time zone'),('stock_adjustments','createdBy','text'),('stock_adjustments','notInLoyverse','boolean'),('stock_adjustments','revision','bigint'),('stock_adjustments','deletedAt','timestamp with time zone'),('movements','id','text'),('movements','userId','text'),('movements','packingDate','text'),('movements','deliverDateTime','text'),('movements','status','text'),('movements','totalQuantity','numeric'),('movements','createdAt','timestamp with time zone'),('movements','updatedAt','timestamp with time zone'),('movements','revision','bigint'),('movements','deletedAt','timestamp with time zone'),('movement_details','id','text'),('movement_details','movementMasterId','text'),('movement_details','shopName','text'),('movement_details','quantity','numeric'),('movement_details','remark','text'),('movement_details','fromLocation','text'),('movement_details','toLocation','text'),('movement_details','status','text'),('movement_details','createdAt','timestamp with time zone'),('movement_details','updatedAt','timestamp with time zone'),('movement_details','stockCounted','boolean'),('movement_details','isNewArrival','boolean'),('movement_details','revision','bigint'),('movement_details','deletedAt','timestamp with time zone'),('user_state','id','bigint'),('user_state','userId','text'),('user_state','flowname','text'),('user_state','referenceId','text'),('user_state','state','text'),('user_state','createdAt','timestamp with time zone'),('user_state','updatedAt','timestamp with time zone'),('user_state','context','jsonb'),('user_state','revision','bigint'),('user_state','deletedAt','timestamp with time zone')) e(name,column_name,datatype) JOIN pg_class c ON c.relname=e.name AND c.relnamespace='stock_operational'::regnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname=e.column_name AND NOT a.attisdropped AND format_type(a.atttypid,a.atttypmod)=e.datatype) INTO valid;
 IF valid<>(CASE WHEN to_regclass('stock_operational.sales_receipt_payments') IS NULL THEN 274 ELSE 287 END) THEN RAISE EXCEPTION 'Unsupported typed-column schema'; END IF;
 SELECT (SELECT count(*) FROM (VALUES ('orders','totalPrice__lexeme','text'),('order_items','quoteQuantity__lexeme','text'),('order_items','deliveredQuantity__lexeme','text'),('shipments','shippingFee__lexeme','text'),('employee_compensations','baseSalary__lexeme','text'),('employee_compensations','commission__lexeme','text'),('employee_compensations','commissionBucketSales__lexeme','text'),('employee_compensations','commissionBucketAmount__lexeme','text'),('employee_compensations','commissionRoundupThreshold__lexeme','text'),('employee_advances','requestedAmount__lexeme','text'),('employee_advances','paidAmount__lexeme','text'),('payroll_settlements','snapshot__lexeme','text'),('expenses','amount__lexeme','text'),('expense_categories','active__lexeme','text'),('shops','active__lexeme','text'),('sales_receipts','totalMoney__lexeme','text'),('sales_receipts','totalTax__lexeme','text'),('sales_receipts','totalDiscount__lexeme','text'),('sales_receipts','tip__lexeme','text'),('sales_receipts','surcharge__lexeme','text'),('sales_receipts','pointsEarned__lexeme','text'),('sales_receipts','pointsDeducted__lexeme','text'),('sales_receipt_items','quantity__lexeme','text'),('sales_receipt_items','price__lexeme','text'),('sales_receipt_items','grossTotalMoney__lexeme','text'),('sales_receipt_items','totalDiscount__lexeme','text'),('sales_receipt_items','totalMoney__lexeme','text'),('sales_receipt_items','cost__lexeme','text'),('sales_receipt_items','costTotal__lexeme','text'),('sales_receipt_items','taxes__lexeme','text'),('sales_receipt_items','lineDiscountsJson__lexeme','text'),('sales_receipt_items','lineTaxesJson__lexeme','text'),('sales_receipt_items','lineModifiersJson__lexeme','text'),('sales_receipt_payments','paymentIndex__lexeme','text'),('sales_receipt_payments','moneyAmount__lexeme','text'),('sales_receipt_payments','paymentDetailsJson__lexeme','text'),('sales_receipt_syncs','receiptCount__lexeme','text'),('sales_receipt_syncs','itemCount__lexeme','text'),('sales_receipt_syncs','paymentCount__lexeme','text'),('sales_profit_cost_overrides','averageItemCost__lexeme','text'),('stock_counts','physicalCount__lexeme','text'),('stock_adjustments','quantity__lexeme','text'),('stock_adjustments','notInLoyverse__lexeme','text'),('movements','totalQuantity__lexeme','text'),('movement_details','quantity__lexeme','text'),('movement_details','stockCounted__lexeme','text'),('movement_details','isNewArrival__lexeme','text'),('user_state','context__lexeme','text')) e(name,column_name,datatype) JOIN pg_class c ON c.relname=e.name AND c.relnamespace='stock_operational'::regnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname=e.column_name AND NOT a.attisdropped AND format_type(a.atttypid,a.atttypmod)=e.datatype) INTO lexemes;
 SELECT count(*) INTO total FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace='stock_operational'::regnamespace AND NOT a.attisdropped AND right(a.attname,8)='__lexeme';
 IF lexemes=48 AND total=48 THEN RETURN 'retained'; END IF;
 IF lexemes=0 AND total=0 THEN
  IF EXISTS(SELECT FROM pg_proc p WHERE p.pronamespace='stock_operational'::regnamespace
   AND p.oid<>'stock_operational.lexeme_mapping_contract_v1()'::regprocedure
   AND strpos(p.prosrc,'__lexeme')>0) THEN RAISE EXCEPTION 'Incomplete lexeme function retirement'; END IF;
  RETURN 'typed';
 END IF;
 RAISE EXCEPTION 'Partial lexeme schema';
END $$;

CREATE FUNCTION stock_operational.media_catalog_v1() RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
SELECT CASE WHEN
 (SELECT count(*)=11 FROM pg_attribute WHERE attrelid='stock_operational.media'::regclass AND attnum>0 AND NOT attisdropped)
 AND (SELECT count(*)=5 FROM pg_constraint WHERE confrelid='stock_operational.media'::regclass AND contype='f' AND convalidated AND confdeltype='r' AND conrelid IN ('stock_operational.order_items'::regclass,'stock_operational.order_bills'::regclass,'stock_operational.movement_details'::regclass,'stock_operational.shipments'::regclass,'stock_operational.stock_adjustments'::regclass))
 AND (SELECT count(*)=5 FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid JOIN pg_namespace n ON n.oid=f.pronamespace WHERE t.tgname='b_media_reference' AND t.tgenabled='O' AND f.proname='bind_media_v1' AND n.nspname='stock_operational')
 THEN CASE stock_operational.media_record_contract_v1() WHEN 'retained' THEN 'media-v1' WHEN 'id-only' THEN 'media-v2' ELSE 'unsupported-media-layout' END ELSE 'unsupported-media-layout' END
$$;

CREATE FUNCTION stock_operational.media_for_location_v1(p_provider text, p_file_id text, p_url text) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE item stock_operational.media;
BEGIN
 SELECT * INTO item FROM stock_operational.media WHERE
  (p_provider='google_drive' AND provider=p_provider AND "providerFileId"=p_file_id) OR
  (p_provider='external_url' AND provider=p_provider AND md5("sourceUrl")=md5(p_url) AND "sourceUrl"=p_url) FOR SHARE;
 IF NOT FOUND THEN
  INSERT INTO stock_operational.media(provider,"providerFileId","sourceUrl") VALUES(p_provider,p_file_id,p_url) ON CONFLICT DO NOTHING RETURNING * INTO item;
  IF NOT FOUND THEN
   SELECT * INTO item FROM stock_operational.media WHERE
    (p_provider='google_drive' AND provider=p_provider AND "providerFileId"=p_file_id) OR
    (p_provider='external_url' AND provider=p_provider AND md5("sourceUrl")=md5(p_url) AND "sourceUrl"=p_url) FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Conflicting media location identity'; END IF;
  END IF;
 END IF;
 IF item."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'Referenced media is deleted'; END IF;
 RETURN item.id;
END $$;

CREATE FUNCTION stock_operational.media_location_v1(url text) RETURNS TABLE(provider text, file_id text)
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $_$
DECLARE found text;
BEGIN
 IF url~'^https?://drive[.]google[.]com/file/d/[A-Za-z0-9_-]+([/?#]|$)' THEN
  found := (regexp_match(url,'^https?://drive[.]google[.]com/file/d/([A-Za-z0-9_-]+)'))[1];
 ELSIF url~'^https?://drive[.]google[.]com/(open|uc|thumbnail)[?]' THEN
  found := (regexp_match(url,'[?&]id=([A-Za-z0-9_-]+)(&|#|$)'))[1];
 END IF;
 RETURN QUERY SELECT CASE WHEN found IS NULL THEN 'external_url' ELSE 'google_drive' END,found;
END $_$;

CREATE FUNCTION stock_operational.media_record_contract_v1() RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE refs integer; urls integer; triggers integer;
BEGIN
 SELECT count(*) INTO refs FROM (VALUES ('order_items','imageMediaId'),('order_bills','imageMediaId'),('movement_details','productImageMediaId'),('shipments','shippingBillMediaId'),('stock_adjustments','photoMediaId')) e(t,c) JOIN pg_attribute a ON a.attrelid=to_regclass('stock_operational.'||e.t) AND a.attname=e.c AND NOT a.attisdropped AND a.atttypid='uuid'::regtype;
 SELECT count(*) INTO urls FROM (VALUES ('order_items','imageUrl'),('order_bills','imageUrl'),('movement_details','productImageUrl'),('shipments','shippingBillUrl'),('stock_adjustments','photoUrl')) e(t,c) JOIN pg_attribute a ON a.attrelid=to_regclass('stock_operational.'||e.t) AND a.attname=e.c AND NOT a.attisdropped AND a.atttypid='text'::regtype;
 SELECT count(*) INTO triggers FROM pg_trigger WHERE tgname='b_media_reference' AND tgenabled='O' AND tgfoid='stock_operational.bind_media_v1()'::regprocedure AND tgrelid IN ('stock_operational.order_items'::regclass,'stock_operational.order_bills'::regclass,'stock_operational.movement_details'::regclass,'stock_operational.shipments'::regclass,'stock_operational.stock_adjustments'::regclass) AND tgnargs=CASE WHEN urls=5 THEN 2 ELSE 1 END;
 IF refs<>5 OR triggers<>5
 OR (SELECT count(*)<>11 FROM pg_attribute WHERE attrelid=to_regclass('stock_operational.media') AND attnum>0 AND NOT attisdropped)
 OR (SELECT count(*)<>5 FROM pg_constraint WHERE confrelid=to_regclass('stock_operational.media') AND contype='f' AND convalidated AND confdeltype='r' AND conrelid IN ('stock_operational.order_items'::regclass,'stock_operational.order_bills'::regclass,'stock_operational.movement_details'::regclass,'stock_operational.shipments'::regclass,'stock_operational.stock_adjustments'::regclass))
 OR (SELECT count(*)<>10 FROM (VALUES ('typed_input_order_items(jsonb)','v'),('typed_project_order_items(stock_operational.order_items)','s'),('typed_input_order_bills(jsonb)','v'),('typed_project_order_bills(stock_operational.order_bills)','s'),('typed_input_movement_details(jsonb)','v'),('typed_project_movement_details(stock_operational.movement_details)','s'),('typed_input_shipments(jsonb)','v'),('typed_project_shipments(stock_operational.shipments)','s'),('typed_input_stock_adjustments(jsonb)','v'),('typed_project_stock_adjustments(stock_operational.stock_adjustments)','s')) e(sig,vol)
     JOIN pg_proc p ON p.oid=to_regprocedure('stock_operational.'||e.sig) AND p.provolatile::text=e.vol AND NOT p.prosecdef)
 OR to_regclass('stock_operational.media') IS NULL OR to_regprocedure('stock_operational.media_url_v1(uuid)') IS NULL OR to_regprocedure('stock_operational.media_ref_for_url_v1(text)') IS NULL THEN RAISE EXCEPTION 'Incomplete media record schema'; END IF;
 IF urls=5 THEN RETURN 'retained'; END IF;
 IF urls=0 THEN RETURN 'id-only'; END IF;
 RAISE EXCEPTION 'Partial media URL retirement';
END $$;

CREATE FUNCTION stock_operational.media_ref_for_url_v1(url text) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE item stock_operational.media; location record;
BEGIN
 IF url IS NULL OR url='' THEN RETURN NULL; END IF;
 SELECT * INTO item FROM stock_operational.media WHERE md5("sourceUrl")=md5(url) AND "sourceUrl"=url FOR SHARE;
 IF FOUND THEN
  IF item."deletedAt" IS NOT NULL THEN RAISE EXCEPTION 'Referenced media is deleted'; END IF;
  RETURN item.id;
 END IF;
 SELECT * INTO location FROM stock_operational.media_location_v1(url);
 RETURN stock_operational.media_for_location_v1(location.provider,location.file_id,url);
END $$;

CREATE FUNCTION stock_operational.media_url_v1(media_id uuid) RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE url text;
BEGIN
 IF media_id IS NULL THEN RETURN ''; END IF;
 SELECT "sourceUrl" INTO url FROM stock_operational.media WHERE id=media_id AND "deletedAt" IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing, hidden or deleted media reference'; END IF;
 RETURN url;
END $$;

CREATE FUNCTION stock_operational.native_timestamp_input(value text) RETURNS timestamp with time zone
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    SET "TimeZone" TO 'UTC'
    SET "DateStyle" TO 'ISO, YMD'
    AS $$
DECLARE instant timestamptz;
BEGIN
 IF value IS NULL OR value='' THEN RETURN NULL; END IF;
 instant := stock_operational.created_at_timestamp(value);
 IF instant IS NULL THEN RAISE EXCEPTION 'Nonempty timestamp requires an unambiguous valid ISO date/time'; END IF;
 PERFORM stock_operational.native_timestamp_text(instant);
 RETURN instant;
END $$;

CREATE FUNCTION stock_operational.native_timestamp_text(value timestamp with time zone) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    SET "TimeZone" TO 'UTC'
    SET "DateStyle" TO 'ISO, YMD'
    AS $$
BEGIN
 IF value IS NULL THEN RETURN NULL; END IF;
 IF NOT isfinite(value) OR extract(year FROM value)<1 OR extract(year FROM value)>9999 THEN RAISE EXCEPTION 'Timestamp outside supported finite ISO range'; END IF;
 IF mod(extract(microseconds FROM value)::bigint,1000)=0 THEN
  RETURN to_char(value AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
 END IF;
 RETURN to_char(value AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
END $$;

CREATE FUNCTION stock_operational.prepare_record_write() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE shape jsonb; blanks jsonb;
BEGIN
 IF TG_TABLE_SCHEMA<>'stock_operational' OR TG_WHEN<>'BEFORE' OR TG_LEVEL<>'ROW'
 OR TG_OP NOT IN ('INSERT','UPDATE') OR TG_NARGS<1 THEN
  RAISE EXCEPTION 'Unsupported record write guard';
 END IF;
 shape := to_jsonb(NEW);
 -- Only explicitly listed text columns are normalized. No full-row JSON
 -- reconstruction, numeric rounding, timestamp parsing or metadata edits.
 SELECT jsonb_object_agg(name,'null'::jsonb) INTO blanks
 FROM unnest(TG_ARGV[1:TG_NARGS-1]) AS fields(name)
 WHERE shape->name='""'::jsonb;
 IF blanks IS NOT NULL THEN
  NEW := jsonb_populate_record(NEW,blanks);
  shape := shape || blanks;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF shape->TG_ARGV[0] IS DISTINCT FROM to_jsonb(OLD)->TG_ARGV[0]
  OR OLD."deletedAt" IS NOT NULL THEN
   RAISE EXCEPTION 'Immutable identity, order or deleted record';
  END IF;
  NEW.revision := OLD.revision+1;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION stock_operational.receipt_payment_storage_v1() RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog'
    AS $$ SELECT 'receipt-payments-jsonb-v1'::text $$;

CREATE FUNCTION stock_operational.soft_delete_contract_v1() RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE expected_tables integer;
BEGIN
 expected_tables:=CASE WHEN to_regclass('stock_operational.sales_receipt_payments') IS NULL THEN 22 ELSE 23 END;
 IF expected_tables=22 THEN
  IF stock_operational.receipt_payment_storage_v1()<>'receipt-payments-jsonb-v1'
   OR NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='stock_operational.sales_receipts'::regclass AND attname='payments' AND NOT attisdropped AND atttypid='jsonb'::regtype AND attnotnull)
   OR to_regprocedure('stock_operational.valid_receipt_payments_v1(jsonb)') IS NULL
  THEN RAISE EXCEPTION 'Incomplete receipt payment retirement'; END IF;
 END IF;
 IF (SELECT count(*)<>expected_tables FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
 WHERE c.relnamespace='stock_operational'::regnamespace AND c.relname IN ('orders','order_items','order_bills','shipments','shipment_orders','employees','employee_compensations','employee_timesheets','employee_advances','payroll_settlements','expenses','expense_categories','shops','sales_receipts','sales_receipt_items','sales_receipt_payments','sales_receipt_syncs','sales_profit_cost_overrides','stock_counts','stock_adjustments','movements','movement_details','user_state')
 AND a.attname='deletedAt' AND a.atttypid='timestamptz'::regtype AND NOT a.attisdropped)
 OR EXISTS(SELECT FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
 WHERE c.relnamespace='stock_operational'::regnamespace AND c.relname IN ('orders','order_items','order_bills','shipments','shipment_orders','employees','employee_compensations','employee_timesheets','employee_advances','payroll_settlements','expenses','expense_categories','shops','sales_receipts','sales_receipt_items','sales_receipt_payments','sales_receipt_syncs','sales_profit_cost_overrides','stock_counts','stock_adjustments','movements','movement_details','user_state')
 AND a.attname='archived_at' AND NOT a.attisdropped)
 OR (SELECT count(*)<>expected_tables FROM pg_trigger WHERE tgname='a_validate' AND tgenabled='O'
 AND tgfoid='stock_operational.prepare_record_write()'::regprocedure AND tgrelid IN ('stock_operational.orders'::regclass,'stock_operational.order_items'::regclass,'stock_operational.order_bills'::regclass,'stock_operational.shipments'::regclass,'stock_operational.shipment_orders'::regclass,'stock_operational.employees'::regclass,'stock_operational.employee_compensations'::regclass,'stock_operational.employee_timesheets'::regclass,'stock_operational.employee_advances'::regclass,'stock_operational.payroll_settlements'::regclass,'stock_operational.expenses'::regclass,'stock_operational.expense_categories'::regclass,'stock_operational.shops'::regclass,'stock_operational.sales_receipts'::regclass,'stock_operational.sales_receipt_items'::regclass,to_regclass('stock_operational.sales_receipt_payments'),'stock_operational.sales_receipt_syncs'::regclass,'stock_operational.sales_profit_cost_overrides'::regclass,'stock_operational.stock_counts'::regclass,'stock_operational.stock_adjustments'::regclass,'stock_operational.movements'::regclass,'stock_operational.movement_details'::regclass,'stock_operational.user_state'::regclass))
 OR (SELECT md5(prosrc)<>'6645ebc280c884f32de85d94ea3fe957' OR prosecdef
 FROM pg_proc WHERE oid='stock_operational.prepare_record_write()'::regprocedure)
 THEN RAISE EXCEPTION 'Incomplete deletedAt schema'; END IF;
 RETURN 'deletedAt';
END $$;

SET default_tablespace = '';

SET default_table_access_method = heap;

CREATE TABLE stock_operational.employee_advances (
    id text NOT NULL,
    "employeeId" text NOT NULL,
    "shopId" text,
    "requestedDate" text,
    "payrollMonth" text,
    "requestedAmount" numeric,
    "paidAmount" numeric,
    status text,
    "paidDate" text,
    reference text,
    note text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT employee_advances_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT employee_advances_id_check CHECK ((id <> ''::text)),
    CONSTRAINT employee_advances_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT "employee_advances_paidAmount_check" CHECK (("paidAmount" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "employee_advances_requestedAmount_check" CHECK (("requestedAmount" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT employee_advances_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_employee_advances(cells jsonb) RETURNS stock_operational.employee_advances
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.employee_advances; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>13 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."employeeId" := nullif((cells->>1),'')::text;
r."shopId" := nullif((cells->>2),'')::text;
r."requestedDate" := nullif((cells->>3),'')::text;
r."payrollMonth" := nullif((cells->>4),'')::text;
r."requestedAmount" := nullif((cells->>5),'')::numeric;
r."paidAmount" := nullif((cells->>6),'')::numeric;
r."status" := nullif((cells->>7),'')::text;
r."paidDate" := nullif((cells->>8),'')::text;
r."reference" := nullif((cells->>9),'')::text;
r."note" := nullif((cells->>10),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>11);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>12);

RETURN r; END $$;

CREATE TABLE stock_operational.employee_compensations (
    migration_id text NOT NULL,
    "employeeId" text NOT NULL,
    "baseSalary" numeric,
    commission numeric,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "updatedBy" text,
    "effectiveFrom" text,
    "compensationType" text,
    "commissionType" text,
    "commissionBucketSales" numeric,
    "commissionBucketAmount" numeric,
    "commissionRoundupThreshold" numeric,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT "employee_compensations_baseSalary_check" CHECK (("baseSalary" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "employee_compensations_commissionBucketAmount_check" CHECK (("commissionBucketAmount" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "employee_compensations_commissionBucketSales_check" CHECK (("commissionBucketSales" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "employee_compensations_commissionRoundupThreshold_check" CHECK (("commissionRoundupThreshold" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT employee_compensations_commission_check CHECK ((commission <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT employee_compensations_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT employee_compensations_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT employee_compensations_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_employee_compensations(cells jsonb) RETURNS stock_operational.employee_compensations
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.employee_compensations; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>12 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."employeeId" := nullif((cells->>0),'')::text;
r."baseSalary" := nullif((cells->>1),'')::numeric;
r."commission" := nullif((cells->>2),'')::numeric;
r."createdAt" := stock_operational.native_timestamp_input(cells->>3);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>4);
r."updatedBy" := nullif((cells->>5),'')::text;
r."effectiveFrom" := nullif((cells->>6),'')::text;
r."compensationType" := nullif((cells->>7),'')::text;
r."commissionType" := nullif((cells->>8),'')::text;
r."commissionBucketSales" := nullif((cells->>9),'')::numeric;
r."commissionBucketAmount" := nullif((cells->>10),'')::numeric;
r."commissionRoundupThreshold" := nullif((cells->>11),'')::numeric;

RETURN r; END $$;

CREATE TABLE stock_operational.employee_timesheets (
    id text NOT NULL,
    "employeeId" text NOT NULL,
    "shopId" text,
    status text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "workdayType" text,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT employee_timesheets_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT employee_timesheets_id_check CHECK ((id <> ''::text)),
    CONSTRAINT employee_timesheets_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT employee_timesheets_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_employee_timesheets(cells jsonb) RETURNS stock_operational.employee_timesheets
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.employee_timesheets; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>7 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."employeeId" := nullif((cells->>1),'')::text;
r."shopId" := nullif((cells->>2),'')::text;
r."status" := nullif((cells->>3),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>4);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>5);
r."workdayType" := nullif((cells->>6),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.employees (
    id text NOT NULL,
    name text,
    phone text,
    status text,
    "hiredDate" text,
    "terminatedDate" text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "createdBy" text,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT employees_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT employees_id_check CHECK ((id <> ''::text)),
    CONSTRAINT employees_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT employees_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_employees(cells jsonb) RETURNS stock_operational.employees
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.employees; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>9 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."name" := nullif((cells->>1),'')::text;
r."phone" := nullif((cells->>2),'')::text;
r."status" := nullif((cells->>3),'')::text;
r."hiredDate" := nullif((cells->>4),'')::text;
r."terminatedDate" := nullif((cells->>5),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>6);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>7);
r."createdBy" := nullif((cells->>8),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.expense_categories (
    id text NOT NULL,
    name text,
    active boolean,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT expense_categories_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT expense_categories_id_check CHECK ((id <> ''::text)),
    CONSTRAINT expense_categories_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT expense_categories_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_expense_categories(cells jsonb) RETURNS stock_operational.expense_categories
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.expense_categories; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>5 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."name" := nullif((cells->>1),'')::text;
IF cells->>2 IS NULL OR cells->>2='' THEN r."active" := NULL;
ELSIF jsonb_typeof(cells->2)='boolean' OR (lower(btrim(cells->>2))) IN ('true','false') THEN r."active" := (lower(btrim(cells->>2)))::boolean;
ELSE RAISE EXCEPTION 'Ambiguous boolean requires an explicit true/false value'; END IF;
r."createdAt" := stock_operational.native_timestamp_input(cells->>3);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>4);
RETURN r; END $$;

CREATE TABLE stock_operational.expenses (
    id text NOT NULL,
    month text,
    "expenseDate" text,
    "shopId" text,
    scope text,
    "categoryId" text,
    name text,
    amount numeric,
    note text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "createdBy" text,
    "deletedAt" timestamp with time zone,
    revision bigint DEFAULT 1 NOT NULL,
    CONSTRAINT expenses_amount_check CHECK ((amount <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT expenses_id_check CHECK ((id <> ''::text)),
    CONSTRAINT expenses_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT expenses_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_expenses(cells jsonb) RETURNS stock_operational.expenses
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.expenses; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>13 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."month" := nullif((cells->>1),'')::text;
r."expenseDate" := nullif((cells->>2),'')::text;
r."shopId" := nullif((cells->>3),'')::text;
r."scope" := nullif((cells->>4),'')::text;
r."categoryId" := nullif((cells->>5),'')::text;
r."name" := nullif((cells->>6),'')::text;
r."amount" := nullif((cells->>7),'')::numeric;
r."note" := nullif((cells->>8),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>9);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>10);
r."createdBy" := nullif((cells->>11),'')::text;
r."deletedAt" := stock_operational.native_timestamp_input(cells->>12);

RETURN r; END $$;

CREATE TABLE stock_operational.movement_details (
    id text NOT NULL,
    "movementMasterId" text NOT NULL,
    "shopName" text,
    quantity numeric,
    remark text,
    "fromLocation" text,
    "toLocation" text,
    status text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "stockCounted" boolean,
    "isNewArrival" boolean,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    "productImageMediaId" uuid,
    "shopId" text,
    "fromLocationId" bigint,
    "toLocationId" bigint,
    CONSTRAINT movement_details_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT movement_details_id_check CHECK ((id <> ''::text)),
    CONSTRAINT movement_details_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT movement_details_quantity_check CHECK ((quantity <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT movement_details_revision_check CHECK ((revision > 0)),
    CONSTRAINT movement_location_pair CHECK (((("fromLocationId" IS NULL) AND ("toLocationId" IS NULL)) OR (("fromLocationId" IS NOT NULL) AND ("toLocationId" IS NOT NULL) AND ("shopId" IS NOT NULL) AND ("fromLocationId" <> "toLocationId"))))
);

CREATE FUNCTION stock_operational.typed_input_movement_details(cells jsonb) RETURNS stock_operational.movement_details
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.movement_details; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>14 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."movementMasterId" := nullif((cells->>1),'')::text;
r."shopName" := nullif((cells->>2),'')::text;
r."quantity" := nullif((cells->>3),'')::numeric;
r."remark" := nullif((cells->>4),'')::text;
r."fromLocation" := nullif((cells->>5),'')::text;
r."toLocation" := nullif((cells->>6),'')::text;
-- JSON population ignores this compatibility key after the physical column is retired.
r := jsonb_populate_record(r,jsonb_build_object('productImageUrl',nullif((cells->>7),'')::text));
r."productImageMediaId" := stock_operational.media_ref_for_url_v1(nullif((cells->>7),'')::text);
IF nullif(cells->>8,'') IS NOT NULL THEN RAISE EXCEPTION 'Movement purchase reference is retired'; END IF;
r."status" := nullif((cells->>9),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>10);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>11);
IF cells->>12 IS NULL OR cells->>12='' THEN r."stockCounted" := NULL;
ELSIF jsonb_typeof(cells->12)='boolean' OR (lower(cells->>12)) IN ('true','false') THEN r."stockCounted" := (lower(cells->>12))::boolean;
ELSE RAISE EXCEPTION 'Ambiguous boolean requires an explicit true/false value'; END IF;
IF cells->>13 IS NULL OR cells->>13='' THEN r."isNewArrival" := NULL;
ELSIF jsonb_typeof(cells->13)='boolean' OR (lower(cells->>13)) IN ('true','false') THEN r."isNewArrival" := (lower(cells->>13))::boolean;
ELSE RAISE EXCEPTION 'Ambiguous boolean requires an explicit true/false value'; END IF;
RETURN r; END $$;

CREATE TABLE stock_operational.movements (
    id text NOT NULL,
    "userId" text,
    "packingDate" text,
    "deliverDateTime" text,
    status text,
    "totalQuantity" numeric,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT movements_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT movements_id_check CHECK ((id <> ''::text)),
    CONSTRAINT movements_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT movements_revision_check CHECK ((revision > 0)),
    CONSTRAINT "movements_totalQuantity_check" CHECK (("totalQuantity" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric])))
);

CREATE FUNCTION stock_operational.typed_input_movements(cells jsonb) RETURNS stock_operational.movements
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.movements; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>8 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."userId" := nullif((cells->>1),'')::text;
r."packingDate" := nullif((cells->>2),'')::text;
r."deliverDateTime" := nullif((cells->>3),'')::text;
r."status" := nullif((cells->>4),'')::text;
r."totalQuantity" := nullif((cells->>5),'')::numeric;
r."createdAt" := stock_operational.native_timestamp_input(cells->>6);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>7);

RETURN r; END $$;

CREATE TABLE stock_operational.order_bills (
    id bigint NOT NULL,
    "orderId" text NOT NULL,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "deletedAt" timestamp with time zone,
    "createdBy" text,
    revision bigint DEFAULT 1 NOT NULL,
    "imageMediaId" uuid,
    CONSTRAINT order_bills_id_check CHECK ((id >= 0)),
    CONSTRAINT order_bills_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT order_bills_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_order_bills(cells jsonb) RETURNS stock_operational.order_bills
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.order_bills; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>7 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."orderId" := nullif((cells->>1),'')::text;
-- JSON population ignores this compatibility key after the physical column is retired.
r := jsonb_populate_record(r,jsonb_build_object('imageUrl',nullif((cells->>2),'')::text));
r."imageMediaId" := stock_operational.media_ref_for_url_v1(nullif((cells->>2),'')::text);
r."createdAt" := stock_operational.native_timestamp_input(cells->>3);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>4);
r."deletedAt" := stock_operational.native_timestamp_input(cells->>5);
r."createdBy" := nullif((cells->>6),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.order_items (
    id bigint NOT NULL,
    "orderId" text NOT NULL,
    "quoteQuantity" numeric,
    "deliveredQuantity" numeric,
    "productCode" text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "deletedAt" timestamp with time zone,
    "createdBy" text,
    revision bigint DEFAULT 1 NOT NULL,
    "imageMediaId" uuid,
    "productId" bigint,
    CONSTRAINT "order_items_deliveredQuantity_check" CHECK (("deliveredQuantity" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT order_items_id_check CHECK ((id >= 0)),
    CONSTRAINT order_items_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT "order_items_quoteQuantity_check" CHECK (("quoteQuantity" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT order_items_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_order_items(cells jsonb) RETURNS stock_operational.order_items
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.order_items; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>10 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."orderId" := nullif((cells->>1),'')::text;
-- JSON population ignores this compatibility key after the physical column is retired.
r := jsonb_populate_record(r,jsonb_build_object('imageUrl',nullif((cells->>2),'')::text));
r."imageMediaId" := stock_operational.media_ref_for_url_v1(nullif((cells->>2),'')::text);
r."quoteQuantity" := nullif((cells->>3),'')::numeric;
r."deliveredQuantity" := nullif((cells->>4),'')::numeric;
r."productCode" := nullif((cells->>5),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>6);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>7);
r."deletedAt" := stock_operational.native_timestamp_input(cells->>8);
r."createdBy" := nullif((cells->>9),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.orders (
    id text NOT NULL,
    status text,
    seller text,
    "totalPrice" numeric,
    remark text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "deletedAt" timestamp with time zone,
    "createdBy" text,
    revision bigint DEFAULT 1 NOT NULL,
    CONSTRAINT orders_id_check CHECK ((id <> ''::text)),
    CONSTRAINT orders_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT orders_revision_check CHECK ((revision > 0)),
    CONSTRAINT "orders_totalPrice_check" CHECK (("totalPrice" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric])))
);

CREATE FUNCTION stock_operational.typed_input_orders(cells jsonb) RETURNS stock_operational.orders
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.orders; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>9 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."status" := nullif((cells->>1),'')::text;
r."seller" := nullif((cells->>2),'')::text;
r."totalPrice" := nullif((cells->>3),'')::numeric;
r."remark" := nullif((cells->>4),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>5);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>6);
r."deletedAt" := stock_operational.native_timestamp_input(cells->>7);
r."createdBy" := nullif((cells->>8),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.payroll_settlements (
    id text NOT NULL,
    "employeeId" text NOT NULL,
    month text,
    "paidDate" text,
    reference text,
    "createdAt" timestamp with time zone,
    snapshot jsonb,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT payroll_settlements_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT payroll_settlements_id_check CHECK ((id <> ''::text)),
    CONSTRAINT payroll_settlements_lifecycle_range CHECK ((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT payroll_settlements_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_payroll_settlements(cells jsonb) RETURNS stock_operational.payroll_settlements
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.payroll_settlements; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>7 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."employeeId" := nullif((cells->>1),'')::text;
r."month" := nullif((cells->>2),'')::text;
r."paidDate" := nullif((cells->>3),'')::text;
r."reference" := nullif((cells->>4),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>5);
r."snapshot" := nullif((cells->>6),'')::jsonb;

RETURN r; END $$;

CREATE TABLE stock_operational.sales_profit_cost_overrides (
    id text NOT NULL,
    month text,
    "accountId" text,
    "averageItemCost" numeric,
    note text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "createdBy" text,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT "sales_profit_cost_overrides_averageItemCost_check" CHECK (("averageItemCost" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT sales_profit_cost_overrides_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT sales_profit_cost_overrides_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_profit_cost_overrides_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT sales_profit_cost_overrides_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_sales_profit_cost_overrides(cells jsonb) RETURNS stock_operational.sales_profit_cost_overrides
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.sales_profit_cost_overrides; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>8 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."month" := nullif((cells->>1),'')::text;
r."accountId" := nullif((cells->>2),'')::text;
r."averageItemCost" := nullif((cells->>3),'')::numeric;
r."note" := nullif((cells->>4),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>5);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>6);
r."createdBy" := nullif((cells->>7),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.sales_receipt_items (
    id text NOT NULL,
    "receiptId" text NOT NULL,
    "lineItemId" text,
    "itemId" text,
    "variantId" text,
    "itemName" text,
    "variantName" text,
    sku text,
    quantity numeric,
    price numeric,
    "grossTotalMoney" numeric,
    "totalDiscount" numeric,
    "totalMoney" numeric,
    cost numeric,
    "costTotal" numeric,
    taxes numeric,
    "lineNote" text,
    "lineDiscountsJson" jsonb,
    "lineTaxesJson" jsonb,
    "lineModifiersJson" jsonb,
    "syncedAt" text,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT statement_timestamp(),
    CONSTRAINT "sales_receipt_items_costTotal_check" CHECK (("costTotal" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT sales_receipt_items_cost_check CHECK ((cost <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT sales_receipt_items_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT "sales_receipt_items_grossTotalMoney_check" CHECK (("grossTotalMoney" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT sales_receipt_items_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_receipt_items_lifecycle_range CHECK ((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT sales_receipt_items_price_check CHECK ((price <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT sales_receipt_items_quantity_check CHECK ((quantity <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT sales_receipt_items_revision_check CHECK ((revision > 0)),
    CONSTRAINT sales_receipt_items_taxes_check CHECK ((taxes <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "sales_receipt_items_totalDiscount_check" CHECK (("totalDiscount" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "sales_receipt_items_totalMoney_check" CHECK (("totalMoney" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric])))
);

CREATE FUNCTION stock_operational.typed_input_sales_receipt_items(cells jsonb) RETURNS stock_operational.sales_receipt_items
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.sales_receipt_items; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>21 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."receiptId" := nullif((cells->>1),'')::text;
r."lineItemId" := nullif((cells->>2),'')::text;
r."itemId" := nullif((cells->>3),'')::text;
r."variantId" := nullif((cells->>4),'')::text;
r."itemName" := nullif((cells->>5),'')::text;
r."variantName" := nullif((cells->>6),'')::text;
r."sku" := nullif((cells->>7),'')::text;
r."quantity" := nullif((cells->>8),'')::numeric;
r."price" := nullif((cells->>9),'')::numeric;
r."grossTotalMoney" := nullif((cells->>10),'')::numeric;
r."totalDiscount" := nullif((cells->>11),'')::numeric;
r."totalMoney" := nullif((cells->>12),'')::numeric;
r."cost" := nullif((cells->>13),'')::numeric;
r."costTotal" := nullif((cells->>14),'')::numeric;
r."taxes" := nullif((cells->>15),'')::numeric;
r."lineNote" := nullif((cells->>16),'')::text;
r."lineDiscountsJson" := nullif((cells->>17),'')::jsonb;
r."lineTaxesJson" := nullif((cells->>18),'')::jsonb;
r."lineModifiersJson" := nullif((cells->>19),'')::jsonb;
r."syncedAt" := nullif((cells->>20),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.sales_receipt_syncs (
    id text NOT NULL,
    "salesDate" text,
    "accountId" text,
    "shopName" text,
    status text,
    "receiptCount" bigint,
    "itemCount" bigint,
    "paymentCount" bigint,
    "syncedAt" text,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT statement_timestamp(),
    CONSTRAINT sales_receipt_syncs_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT sales_receipt_syncs_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_receipt_syncs_lifecycle_range CHECK ((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT sales_receipt_syncs_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_sales_receipt_syncs(cells jsonb) RETURNS stock_operational.sales_receipt_syncs
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.sales_receipt_syncs; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>9 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."salesDate" := nullif((cells->>1),'')::text;
r."accountId" := nullif((cells->>2),'')::text;
r."shopName" := nullif((cells->>3),'')::text;
r."status" := nullif((cells->>4),'')::text;
r."receiptCount" := nullif((cells->>5),'')::bigint;
r."itemCount" := nullif((cells->>6),'')::bigint;
r."paymentCount" := nullif((cells->>7),'')::bigint;
r."syncedAt" := nullif((cells->>8),'')::text;

RETURN r; END $$;

CREATE FUNCTION stock_operational.valid_receipt_payments_v1(value jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE STRICT
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE payment jsonb; seen text[]:=ARRAY[]::text[]; field text;
 keys constant text[]:=ARRAY['id','paymentTypeId','paymentName','paymentType','moneyAmount','syncedAt','createdAt'];
BEGIN
 IF jsonb_typeof(value)<>'array' THEN RETURN false; END IF;
 FOR payment IN SELECT * FROM jsonb_array_elements(value) LOOP
  IF jsonb_typeof(payment)<>'object' OR NOT payment ?& keys OR payment-keys<>'{}'::jsonb THEN RETURN false; END IF;
  FOREACH field IN ARRAY keys LOOP
   IF jsonb_typeof(payment->field) NOT IN ('string','null') OR payment->>field='' THEN RETURN false; END IF;
  END LOOP;
  IF payment->>'id' IS NULL OR payment->>'id'=ANY(seen) THEN RETURN false; END IF;
  seen:=array_append(seen,payment->>'id');
  IF payment->>'moneyAmount' IS NOT NULL AND (payment->>'moneyAmount')::numeric::text<>payment->>'moneyAmount' THEN RETURN false; END IF;
  IF payment->>'createdAt' IS NOT NULL AND stock_operational.native_timestamp_text(stock_operational.native_timestamp_input(payment->>'createdAt')) IS DISTINCT FROM payment->>'createdAt' THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow OR invalid_datetime_format OR raise_exception THEN RETURN false;
END$$;

CREATE TABLE stock_operational.sales_receipts (
    id text NOT NULL,
    "salesDate" text,
    "accountId" text,
    "shopName" text,
    "receiptNumber" text,
    "receiptType" text,
    "refundFor" text,
    "order" text,
    "receiptDate" text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "cancelledAt" text,
    source text,
    "storeId" text,
    "employeeId" text,
    "customerId" text,
    "posDeviceId" text,
    "diningOption" text,
    "totalMoney" numeric,
    "totalTax" numeric,
    "totalDiscount" numeric,
    tip numeric,
    surcharge numeric,
    "pointsEarned" numeric,
    "pointsDeducted" numeric,
    "syncedAt" text,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    payments jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT sales_receipts_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT sales_receipts_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_receipts_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT sales_receipts_payments_shape CHECK (stock_operational.valid_receipt_payments_v1(payments)),
    CONSTRAINT "sales_receipts_pointsDeducted_check" CHECK (("pointsDeducted" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "sales_receipts_pointsEarned_check" CHECK (("pointsEarned" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT sales_receipts_revision_check CHECK ((revision > 0)),
    CONSTRAINT sales_receipts_surcharge_check CHECK ((surcharge <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT sales_receipts_tip_check CHECK ((tip <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "sales_receipts_totalDiscount_check" CHECK (("totalDiscount" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "sales_receipts_totalMoney_check" CHECK (("totalMoney" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT "sales_receipts_totalTax_check" CHECK (("totalTax" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric])))
);

CREATE FUNCTION stock_operational.typed_input_sales_receipts(cells jsonb) RETURNS stock_operational.sales_receipts
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.sales_receipts; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>26 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."salesDate" := nullif((cells->>1),'')::text;
r."accountId" := nullif((cells->>2),'')::text;
r."shopName" := nullif((cells->>3),'')::text;
r."receiptNumber" := nullif((cells->>4),'')::text;
r."receiptType" := nullif((cells->>5),'')::text;
r."refundFor" := nullif((cells->>6),'')::text;
r."order" := nullif((cells->>7),'')::text;
r."receiptDate" := nullif((cells->>8),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>9);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>10);
r."cancelledAt" := nullif((cells->>11),'')::text;
r."source" := nullif((cells->>12),'')::text;
r."storeId" := nullif((cells->>13),'')::text;
r."employeeId" := nullif((cells->>14),'')::text;
r."customerId" := nullif((cells->>15),'')::text;
r."posDeviceId" := nullif((cells->>16),'')::text;
r."diningOption" := nullif((cells->>17),'')::text;
r."totalMoney" := nullif((cells->>18),'')::numeric;
r."totalTax" := nullif((cells->>19),'')::numeric;
r."totalDiscount" := nullif((cells->>20),'')::numeric;
r."tip" := nullif((cells->>21),'')::numeric;
r."surcharge" := nullif((cells->>22),'')::numeric;
r."pointsEarned" := nullif((cells->>23),'')::numeric;
r."pointsDeducted" := nullif((cells->>24),'')::numeric;
r."syncedAt" := nullif((cells->>25),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.shipment_orders (
    id text NOT NULL,
    "shipmentId" text NOT NULL,
    "orderId" text NOT NULL,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "deletedAt" timestamp with time zone,
    "createdBy" text,
    revision bigint DEFAULT 1 NOT NULL,
    CONSTRAINT shipment_orders_id_check CHECK ((id <> ''::text)),
    CONSTRAINT shipment_orders_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT shipment_orders_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_shipment_orders(cells jsonb) RETURNS stock_operational.shipment_orders
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.shipment_orders; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>7 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."shipmentId" := nullif((cells->>1),'')::text;
r."orderId" := nullif((cells->>2),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>3);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>4);
r."deletedAt" := stock_operational.native_timestamp_input(cells->>5);
r."createdBy" := nullif((cells->>6),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.shipments (
    id text NOT NULL,
    status text,
    carrier text,
    "poNumber" text,
    "shippingFee" numeric,
    remark text,
    "shippedAt" text,
    "deliveredAt" text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    "deletedAt" timestamp with time zone,
    "createdBy" text,
    revision bigint DEFAULT 1 NOT NULL,
    "shippingBillMediaId" uuid,
    CONSTRAINT shipments_id_check CHECK ((id <> ''::text)),
    CONSTRAINT shipments_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT shipments_revision_check CHECK ((revision > 0)),
    CONSTRAINT "shipments_shippingFee_check" CHECK (("shippingFee" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric])))
);

CREATE FUNCTION stock_operational.typed_input_shipments(cells jsonb) RETURNS stock_operational.shipments
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.shipments; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>13 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."status" := nullif((cells->>1),'')::text;
r."carrier" := nullif((cells->>2),'')::text;
r."poNumber" := nullif((cells->>3),'')::text;
r."shippingFee" := nullif((cells->>4),'')::numeric;
r."remark" := nullif((cells->>5),'')::text;
r."shippedAt" := nullif((cells->>6),'')::text;
r."deliveredAt" := nullif((cells->>7),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>8);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>9);
r."deletedAt" := stock_operational.native_timestamp_input(cells->>10);
r."createdBy" := nullif((cells->>11),'')::text;
-- JSON population ignores this compatibility key after the physical column is retired.
r := jsonb_populate_record(r,jsonb_build_object('shippingBillUrl',nullif((cells->>12),'')::text));
r."shippingBillMediaId" := stock_operational.media_ref_for_url_v1(nullif((cells->>12),'')::text);

RETURN r; END $$;

CREATE TABLE stock_operational.shops (
    id text NOT NULL,
    name text,
    active boolean,
    "loyverseAccountId" text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT shops_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT shops_id_check CHECK ((id <> ''::text)),
    CONSTRAINT shops_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT shops_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_shops(cells jsonb) RETURNS stock_operational.shops
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.shops; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>6 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."name" := nullif((cells->>1),'')::text;
IF cells->>2 IS NULL OR cells->>2='' THEN r."active" := NULL;
ELSIF jsonb_typeof(cells->2)='boolean' OR (lower(btrim(cells->>2))) IN ('true','false') THEN r."active" := (lower(btrim(cells->>2)))::boolean;
ELSE RAISE EXCEPTION 'Ambiguous boolean requires an explicit true/false value'; END IF;
r."loyverseAccountId" := nullif((cells->>3),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>4);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>5);
RETURN r; END $$;

CREATE TABLE stock_operational.stock_adjustments (
    id text NOT NULL,
    "accountId" text,
    "shopName" text,
    date text,
    direction text,
    reason text,
    "employeeId" text,
    "employeeName" text,
    quantity numeric,
    "itemDescription" text,
    note text,
    "reversesId" text,
    "replacesId" text,
    "createdAt" timestamp with time zone,
    "createdBy" text,
    "notInLoyverse" boolean,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    "photoMediaId" uuid,
    CONSTRAINT stock_adjustments_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT stock_adjustments_id_check CHECK ((id <> ''::text)),
    CONSTRAINT stock_adjustments_lifecycle_range CHECK ((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT stock_adjustments_quantity_check CHECK ((quantity <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT stock_adjustments_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_stock_adjustments(cells jsonb) RETURNS stock_operational.stock_adjustments
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.stock_adjustments; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>17 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."accountId" := nullif((cells->>1),'')::text;
r."shopName" := nullif((cells->>2),'')::text;
r."date" := nullif((cells->>3),'')::text;
r."direction" := nullif((cells->>4),'')::text;
r."reason" := nullif((cells->>5),'')::text;
r."employeeId" := nullif((cells->>6),'')::text;
r."employeeName" := nullif((cells->>7),'')::text;
r."quantity" := nullif((cells->>8),'')::numeric;
r."itemDescription" := nullif((cells->>9),'')::text;
-- JSON population ignores this compatibility key after the physical column is retired.
r := jsonb_populate_record(r,jsonb_build_object('photoUrl',nullif((cells->>10),'')::text));
r."photoMediaId" := stock_operational.media_ref_for_url_v1(nullif((cells->>10),'')::text);
r."note" := nullif((cells->>11),'')::text;
r."reversesId" := nullif((cells->>12),'')::text;
r."replacesId" := nullif((cells->>13),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>14);
r."createdBy" := nullif((cells->>15),'')::text;
IF cells->>16 IS NULL OR cells->>16='' THEN r."notInLoyverse" := NULL;
ELSIF jsonb_typeof(cells->16)='boolean' OR (lower(cells->>16)) IN ('true','false') THEN r."notInLoyverse" := (lower(cells->>16))::boolean;
ELSE RAISE EXCEPTION 'Ambiguous boolean requires an explicit true/false value'; END IF;
RETURN r; END $$;

CREATE TABLE stock_operational.stock_counts (
    id text NOT NULL,
    month text,
    "accountId" text,
    "shopName" text,
    "physicalCount" numeric,
    note text,
    "countedAt" text,
    "updatedAt" timestamp with time zone,
    "updatedBy" text,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT statement_timestamp(),
    CONSTRAINT stock_counts_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT stock_counts_id_check CHECK ((id <> ''::text)),
    CONSTRAINT stock_counts_lifecycle_range CHECK (((("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT "stock_counts_physicalCount_check" CHECK (("physicalCount" <> ALL (ARRAY['NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric]))),
    CONSTRAINT stock_counts_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_stock_counts(cells jsonb) RETURNS stock_operational.stock_counts
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.stock_counts; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>9 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."month" := nullif((cells->>1),'')::text;
r."accountId" := nullif((cells->>2),'')::text;
r."shopName" := nullif((cells->>3),'')::text;
r."physicalCount" := nullif((cells->>4),'')::numeric;
r."note" := nullif((cells->>5),'')::text;
r."countedAt" := nullif((cells->>6),'')::text;
r."updatedAt" := stock_operational.native_timestamp_input(cells->>7);
r."updatedBy" := nullif((cells->>8),'')::text;

RETURN r; END $$;

CREATE TABLE stock_operational.user_state (
    id bigint NOT NULL,
    "userId" text,
    flowname text,
    "referenceId" text,
    state text,
    "createdAt" timestamp with time zone,
    "updatedAt" timestamp with time zone,
    context jsonb,
    revision bigint DEFAULT 1 NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT user_state_deleted_at_range CHECK ((("deletedAt" IS NULL) OR (("deletedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("deletedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone)))),
    CONSTRAINT user_state_id_check CHECK ((id >= 0)),
    CONSTRAINT user_state_lifecycle_range CHECK (((("createdAt" IS NULL) OR (("createdAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("createdAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))) AND (("updatedAt" IS NULL) OR (("updatedAt" >= '0001-01-01 00:00:00+00'::timestamp with time zone) AND ("updatedAt" < '10000-01-01 00:00:00+00'::timestamp with time zone))))),
    CONSTRAINT user_state_revision_check CHECK ((revision > 0))
);

CREATE FUNCTION stock_operational.typed_input_user_state(cells jsonb) RETURNS stock_operational.user_state
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE r stock_operational.user_state; BEGIN
IF jsonb_typeof(cells) IS DISTINCT FROM 'array' OR jsonb_array_length(cells)>8 OR jsonb_array_length(cells)<1 THEN RAISE EXCEPTION 'Invalid row width'; END IF;
IF EXISTS(SELECT FROM jsonb_array_elements(cells) v WHERE jsonb_typeof(v) NOT IN ('string','number','boolean','null')) THEN RAISE EXCEPTION 'Invalid cell scalar'; END IF;
r."id" := nullif((cells->>0),'')::text;
r."userId" := nullif((cells->>1),'')::text;
r."flowname" := nullif((cells->>2),'')::text;
r."referenceId" := nullif((cells->>3),'')::text;
r."state" := nullif((cells->>4),'')::text;
r."createdAt" := stock_operational.native_timestamp_input(cells->>5);
r."updatedAt" := stock_operational.native_timestamp_input(cells->>6);
r."context" := nullif((cells->>7),'')::jsonb;
IF jsonb_typeof(cells->0) NOT IN ('string','null') THEN RAISE EXCEPTION 'LINE state identifiers require text'; END IF;
IF jsonb_typeof(cells->1) NOT IN ('string','null') THEN RAISE EXCEPTION 'LINE state identifiers require text'; END IF;
IF jsonb_typeof(cells->2) NOT IN ('string','null') THEN RAISE EXCEPTION 'LINE state identifiers require text'; END IF;
IF jsonb_typeof(cells->3) NOT IN ('string','null') THEN RAISE EXCEPTION 'LINE state identifiers require text'; END IF;
IF jsonb_typeof(cells->4) NOT IN ('string','null') THEN RAISE EXCEPTION 'LINE state identifiers require text'; END IF;
RETURN r; END $$;

CREATE FUNCTION stock_operational.typed_project_employee_advances(r stock_operational.employee_advances) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."employeeId",'')),
 to_jsonb(coalesce(r."shopId",'')),
 to_jsonb(coalesce(r."requestedDate",'')),
 to_jsonb(coalesce(r."payrollMonth",'')),
 to_jsonb(coalesce(r."requestedAmount"::text,'')),
 to_jsonb(coalesce(r."paidAmount"::text,'')),
 to_jsonb(coalesce(r."status",'')),
 to_jsonb(coalesce(r."paidDate",'')),
 to_jsonb(coalesce(r."reference",'')),
 to_jsonb(coalesce(r."note",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')));
$$;

CREATE FUNCTION stock_operational.typed_project_employee_compensations(r stock_operational.employee_compensations) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."employeeId",'')),
 to_jsonb(coalesce(r."baseSalary"::text,'')),
 to_jsonb(coalesce(r."commission"::text,'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(r."updatedBy",'')),
 to_jsonb(coalesce(r."effectiveFrom",'')),
 to_jsonb(coalesce(r."compensationType",'')),
 to_jsonb(coalesce(r."commissionType",'')),
 to_jsonb(coalesce(r."commissionBucketSales"::text,'')),
 to_jsonb(coalesce(r."commissionBucketAmount"::text,'')),
 to_jsonb(coalesce(r."commissionRoundupThreshold"::text,'')));
$$;

CREATE FUNCTION stock_operational.typed_project_employee_timesheets(r stock_operational.employee_timesheets) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."employeeId",'')),
 to_jsonb(coalesce(r."shopId",'')),
 to_jsonb(coalesce(r."status",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(r."workdayType",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_employees(r stock_operational.employees) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."name",'')),
 to_jsonb(coalesce(r."phone",'')),
 to_jsonb(coalesce(r."status",'')),
 to_jsonb(coalesce(r."hiredDate",'')),
 to_jsonb(coalesce(r."terminatedDate",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_expense_categories(r stock_operational.expense_categories) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."name",'')),
 coalesce(to_jsonb(r."active"),'""'::jsonb),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')));
$$;

CREATE FUNCTION stock_operational.typed_project_expenses(r stock_operational.expenses) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."month",'')),
 to_jsonb(coalesce(r."expenseDate",'')),
 to_jsonb(coalesce(r."shopId",'')),
 to_jsonb(coalesce(r."scope",'')),
 to_jsonb(coalesce(r."categoryId",'')),
 to_jsonb(coalesce(r."name",'')),
 to_jsonb(coalesce(r."amount"::text,'')),
 to_jsonb(coalesce(r."note",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."deletedAt"),'')));
$$;

CREATE FUNCTION stock_operational.typed_project_movement_details(r stock_operational.movement_details) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."movementMasterId",'')),
 to_jsonb(coalesce(r."shopName",'')),
 to_jsonb(coalesce(r."quantity"::text,'')),
 to_jsonb(coalesce(r."remark",'')),
 to_jsonb(coalesce(r."fromLocation",'')),
 to_jsonb(coalesce(r."toLocation",'')),
 to_jsonb(stock_operational.media_url_v1(r."productImageMediaId")),
 to_jsonb(''::text),
 to_jsonb(coalesce(r."status",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 coalesce(to_jsonb(r."stockCounted"),'""'::jsonb),
 coalesce(to_jsonb(r."isNewArrival"),'""'::jsonb));
$$;

CREATE FUNCTION stock_operational.typed_project_movements(r stock_operational.movements) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."userId",'')),
 to_jsonb(coalesce(r."packingDate",'')),
 to_jsonb(coalesce(r."deliverDateTime",'')),
 to_jsonb(coalesce(r."status",'')),
 to_jsonb(coalesce(r."totalQuantity"::text,'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')));
$$;

CREATE FUNCTION stock_operational.typed_project_order_bills(r stock_operational.order_bills) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."orderId",'')),
 to_jsonb(stock_operational.media_url_v1(r."imageMediaId")),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."deletedAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_order_items(r stock_operational.order_items) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."orderId",'')),
 to_jsonb(stock_operational.media_url_v1(r."imageMediaId")),
 to_jsonb(coalesce(r."quoteQuantity"::text,'')),
 to_jsonb(coalesce(r."deliveredQuantity"::text,'')),
 to_jsonb(coalesce(r."productCode",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."deletedAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_orders(r stock_operational.orders) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."status",'')),
 to_jsonb(coalesce(r."seller",'')),
 to_jsonb(coalesce(r."totalPrice"::text,'')),
 to_jsonb(coalesce(r."remark",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."deletedAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_payroll_settlements(r stock_operational.payroll_settlements) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."employeeId",'')),
 to_jsonb(coalesce(r."month",'')),
 to_jsonb(coalesce(r."paidDate",'')),
 to_jsonb(coalesce(r."reference",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(r."snapshot"::text,'')));
$$;

CREATE FUNCTION stock_operational.typed_project_sales_profit_cost_overrides(r stock_operational.sales_profit_cost_overrides) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."month",'')),
 to_jsonb(coalesce(r."accountId",'')),
 to_jsonb(coalesce(r."averageItemCost"::text,'')),
 to_jsonb(coalesce(r."note",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_sales_receipt_items(r stock_operational.sales_receipt_items) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."receiptId",'')),
 to_jsonb(coalesce(r."lineItemId",'')),
 to_jsonb(coalesce(r."itemId",'')),
 to_jsonb(coalesce(r."variantId",'')),
 to_jsonb(coalesce(r."itemName",'')),
 to_jsonb(coalesce(r."variantName",'')),
 to_jsonb(coalesce(r."sku",'')),
 to_jsonb(coalesce(r."quantity"::text,'')),
 to_jsonb(coalesce(r."price"::text,'')),
 to_jsonb(coalesce(r."grossTotalMoney"::text,'')),
 to_jsonb(coalesce(r."totalDiscount"::text,'')),
 to_jsonb(coalesce(r."totalMoney"::text,'')),
 to_jsonb(coalesce(r."cost"::text,'')),
 to_jsonb(coalesce(r."costTotal"::text,'')),
 to_jsonb(coalesce(r."taxes"::text,'')),
 to_jsonb(coalesce(r."lineNote",'')),
 to_jsonb(coalesce(r."lineDiscountsJson"::text,'')),
 to_jsonb(coalesce(r."lineTaxesJson"::text,'')),
 to_jsonb(coalesce(r."lineModifiersJson"::text,'')),
 to_jsonb(coalesce(r."syncedAt",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_sales_receipt_syncs(r stock_operational.sales_receipt_syncs) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."salesDate",'')),
 to_jsonb(coalesce(r."accountId",'')),
 to_jsonb(coalesce(r."shopName",'')),
 to_jsonb(coalesce(r."status",'')),
 to_jsonb(coalesce(r."receiptCount"::text,'')),
 to_jsonb(coalesce(r."itemCount"::text,'')),
 to_jsonb(coalesce(r."paymentCount"::text,'')),
 to_jsonb(coalesce(r."syncedAt",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_sales_receipts(r stock_operational.sales_receipts) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."salesDate",'')),
 to_jsonb(coalesce(r."accountId",'')),
 to_jsonb(coalesce(r."shopName",'')),
 to_jsonb(coalesce(r."receiptNumber",'')),
 to_jsonb(coalesce(r."receiptType",'')),
 to_jsonb(coalesce(r."refundFor",'')),
 to_jsonb(coalesce(r."order",'')),
 to_jsonb(coalesce(r."receiptDate",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(r."cancelledAt",'')),
 to_jsonb(coalesce(r."source",'')),
 to_jsonb(coalesce(r."storeId",'')),
 to_jsonb(coalesce(r."employeeId",'')),
 to_jsonb(coalesce(r."customerId",'')),
 to_jsonb(coalesce(r."posDeviceId",'')),
 to_jsonb(coalesce(r."diningOption",'')),
 to_jsonb(coalesce(r."totalMoney"::text,'')),
 to_jsonb(coalesce(r."totalTax"::text,'')),
 to_jsonb(coalesce(r."totalDiscount"::text,'')),
 to_jsonb(coalesce(r."tip"::text,'')),
 to_jsonb(coalesce(r."surcharge"::text,'')),
 to_jsonb(coalesce(r."pointsEarned"::text,'')),
 to_jsonb(coalesce(r."pointsDeducted"::text,'')),
 to_jsonb(coalesce(r."syncedAt",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_shipment_orders(r stock_operational.shipment_orders) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."shipmentId",'')),
 to_jsonb(coalesce(r."orderId",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."deletedAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_shipments(r stock_operational.shipments) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."status",'')),
 to_jsonb(coalesce(r."carrier",'')),
 to_jsonb(coalesce(r."poNumber",'')),
 to_jsonb(coalesce(r."shippingFee"::text,'')),
 to_jsonb(coalesce(r."remark",'')),
 to_jsonb(coalesce(r."shippedAt",'')),
 to_jsonb(coalesce(r."deliveredAt",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."deletedAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')),
 to_jsonb(stock_operational.media_url_v1(r."shippingBillMediaId")));
$$;

CREATE FUNCTION stock_operational.typed_project_shops(r stock_operational.shops) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."name",'')),
 coalesce(to_jsonb(r."active"),'""'::jsonb),
 to_jsonb(coalesce(r."loyverseAccountId",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')));
$$;

CREATE FUNCTION stock_operational.typed_project_stock_adjustments(r stock_operational.stock_adjustments) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."accountId",'')),
 to_jsonb(coalesce(r."shopName",'')),
 to_jsonb(coalesce(r."date",'')),
 to_jsonb(coalesce(r."direction",'')),
 to_jsonb(coalesce(r."reason",'')),
 to_jsonb(coalesce(r."employeeId",'')),
 to_jsonb(coalesce(r."employeeName",'')),
 to_jsonb(coalesce(r."quantity"::text,'')),
 to_jsonb(coalesce(r."itemDescription",'')),
 to_jsonb(stock_operational.media_url_v1(r."photoMediaId")),
 to_jsonb(coalesce(r."note",'')),
 to_jsonb(coalesce(r."reversesId",'')),
 to_jsonb(coalesce(r."replacesId",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(r."createdBy",'')),
 coalesce(to_jsonb(r."notInLoyverse"),'""'::jsonb));
$$;

CREATE FUNCTION stock_operational.typed_project_stock_counts(r stock_operational.stock_counts) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."month",'')),
 to_jsonb(coalesce(r."accountId",'')),
 to_jsonb(coalesce(r."shopName",'')),
 to_jsonb(coalesce(r."physicalCount"::text,'')),
 to_jsonb(coalesce(r."note",'')),
 to_jsonb(coalesce(r."countedAt",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(r."updatedBy",'')));
$$;

CREATE FUNCTION stock_operational.typed_project_user_state(r stock_operational.user_state) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$ SELECT jsonb_build_array(
 to_jsonb(coalesce(r."id",'')),
 to_jsonb(coalesce(r."userId",'')),
 to_jsonb(coalesce(r."flowname",'')),
 to_jsonb(coalesce(r."referenceId",'')),
 to_jsonb(coalesce(r."state",'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."createdAt"),'')),
 to_jsonb(coalesce(stock_operational.native_timestamp_text(r."updatedAt"),'')),
 to_jsonb(coalesce(r."context"::text,'')));
$$;

CREATE TABLE stock_configuration.loyverse_accounts (
    id text NOT NULL,
    "shopName" text NOT NULL,
    "storeId" text,
    "accessToken" text,
    active boolean NOT NULL,
    "sortOrder" bigint NOT NULL,
    "createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT "loyverse_accounts_accessToken_check" CHECK ((("accessToken" IS NULL) OR ("accessToken" = btrim("accessToken")))),
    CONSTRAINT loyverse_accounts_check CHECK (((NOT active) OR COALESCE((length("accessToken") > 0), false))),
    CONSTRAINT "loyverse_accounts_createdAt_check" CHECK (isfinite("createdAt")),
    CONSTRAINT loyverse_accounts_id_check CHECK (((id <> ''::text) AND (id = btrim(id)))),
    CONSTRAINT "loyverse_accounts_shopName_check" CHECK ((("shopName" <> ''::text) AND ("shopName" = btrim("shopName")))),
    CONSTRAINT "loyverse_accounts_sortOrder_check" CHECK ((("sortOrder" >= 0) AND ("sortOrder" <= '9007199254740991'::bigint))),
    CONSTRAINT "loyverse_accounts_storeId_check" CHECK ((("storeId" IS NULL) OR (("storeId" <> ''::text) AND ("storeId" = btrim("storeId"))))),
    CONSTRAINT "loyverse_accounts_updatedAt_check" CHECK (isfinite("updatedAt"))
);

CREATE TABLE stock_migration.employee_advances (
    id text NOT NULL,
    "employeeId" text NOT NULL,
    "shopId" text,
    "requestedDate" text,
    "payrollMonth" text,
    "requestedAmount" numeric,
    "paidAmount" numeric,
    status text,
    "paidDate" text,
    reference text,
    note text,
    "createdAt" text,
    "updatedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT employee_advances_id_check CHECK ((id <> ''::text)),
    CONSTRAINT employee_advances_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT employee_advances_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.employee_compensations (
    migration_id text NOT NULL,
    "employeeId" text NOT NULL,
    "baseSalary" numeric,
    commission numeric,
    "createdAt" text,
    "updatedAt" text,
    "updatedBy" text,
    "effectiveFrom" text,
    "compensationType" text,
    "commissionType" text,
    "commissionBucketSales" numeric,
    "commissionBucketAmount" numeric,
    "commissionRoundupThreshold" numeric,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT employee_compensations_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT employee_compensations_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.employee_timesheets (
    id text NOT NULL,
    "employeeId" text NOT NULL,
    "shopId" text,
    status text,
    "createdAt" text,
    "updatedAt" text,
    "workdayType" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT employee_timesheets_id_check CHECK ((id <> ''::text)),
    CONSTRAINT employee_timesheets_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT employee_timesheets_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.employees (
    id text NOT NULL,
    name text,
    phone text,
    status text,
    "hiredDate" text,
    "terminatedDate" text,
    "createdAt" text,
    "updatedAt" text,
    "createdBy" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT employees_id_check CHECK ((id <> ''::text)),
    CONSTRAINT employees_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT employees_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.expense_categories (
    id text NOT NULL,
    name text,
    active boolean,
    "createdAt" text,
    "updatedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT expense_categories_id_check CHECK ((id <> ''::text)),
    CONSTRAINT expense_categories_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT expense_categories_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.expenses (
    id text NOT NULL,
    month text,
    "expenseDate" text,
    "shopId" text,
    scope text,
    "categoryId" text,
    name text,
    amount numeric,
    note text,
    "createdAt" text,
    "updatedAt" text,
    "createdBy" text,
    "deletedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT expenses_id_check CHECK ((id <> ''::text)),
    CONSTRAINT expenses_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT expenses_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.import_batches (
    checksum text NOT NULL,
    workbook text NOT NULL,
    snapshot jsonb NOT NULL,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT import_batches_checksum_check CHECK ((length(checksum) = 64))
);

CREATE TABLE stock_migration.movement_details (
    id text NOT NULL,
    "movementMasterId" text NOT NULL,
    "shopName" text,
    quantity numeric,
    remark text,
    "fromLocation" text,
    "toLocation" text,
    "productImageUrl" text,
    "purchaseDetailId" text,
    status text,
    "createdAt" text,
    "updatedAt" text,
    "stockCounted" boolean,
    "isNewArrival" boolean,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT movement_details_id_check CHECK ((id <> ''::text)),
    CONSTRAINT movement_details_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT movement_details_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.movements (
    id text NOT NULL,
    "userId" text,
    "packingDate" text,
    "deliverDateTime" text,
    status text,
    "totalQuantity" numeric,
    "createdAt" text,
    "updatedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT movements_id_check CHECK ((id <> ''::text)),
    CONSTRAINT movements_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT movements_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.order_bills (
    id text NOT NULL,
    "orderId" text NOT NULL,
    "imageUrl" text,
    "createdAt" text,
    "updatedAt" text,
    "deletedAt" text,
    "createdBy" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT order_bills_id_check CHECK ((id <> ''::text)),
    CONSTRAINT order_bills_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT order_bills_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.order_items (
    id text NOT NULL,
    "orderId" text NOT NULL,
    "imageUrl" text,
    "quoteQuantity" numeric,
    "deliveredQuantity" numeric,
    "productCode" text,
    "createdAt" text,
    "updatedAt" text,
    "deletedAt" text,
    "createdBy" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT order_items_id_check CHECK ((id <> ''::text)),
    CONSTRAINT order_items_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT order_items_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.orders (
    id text NOT NULL,
    status text,
    seller text,
    "totalPrice" numeric,
    remark text,
    "createdAt" text,
    "updatedAt" text,
    "deletedAt" text,
    "createdBy" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT orders_id_check CHECK ((id <> ''::text)),
    CONSTRAINT orders_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT orders_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.payroll_settlements (
    id text NOT NULL,
    "employeeId" text NOT NULL,
    month text,
    "paidDate" text,
    reference text,
    "createdAt" text,
    snapshot jsonb,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT payroll_settlements_id_check CHECK ((id <> ''::text)),
    CONSTRAINT payroll_settlements_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT payroll_settlements_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.sales_profit_cost_overrides (
    id text NOT NULL,
    month text,
    "accountId" text,
    "averageItemCost" numeric,
    note text,
    "createdAt" text,
    "updatedAt" text,
    "createdBy" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT sales_profit_cost_overrides_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_profit_cost_overrides_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT sales_profit_cost_overrides_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.sales_receipt_items (
    id text NOT NULL,
    "receiptId" text NOT NULL,
    "lineItemId" text,
    "itemId" text,
    "variantId" text,
    "itemName" text,
    "variantName" text,
    sku text,
    quantity numeric,
    price numeric,
    "grossTotalMoney" numeric,
    "totalDiscount" numeric,
    "totalMoney" numeric,
    cost numeric,
    "costTotal" numeric,
    taxes numeric,
    "lineNote" text,
    "lineDiscountsJson" jsonb,
    "lineTaxesJson" jsonb,
    "lineModifiersJson" jsonb,
    "syncedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT sales_receipt_items_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_receipt_items_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT sales_receipt_items_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.sales_receipt_payments (
    id text NOT NULL,
    "receiptId" text NOT NULL,
    "paymentIndex" bigint,
    "paymentTypeId" text,
    "paymentName" text,
    "paymentType" text,
    "moneyAmount" numeric,
    "paidAt" text,
    "paymentDetailsJson" jsonb,
    "syncedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT sales_receipt_payments_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_receipt_payments_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT sales_receipt_payments_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.sales_receipt_syncs (
    id text NOT NULL,
    "salesDate" text,
    "accountId" text,
    "shopName" text,
    status text,
    "receiptCount" bigint,
    "itemCount" bigint,
    "paymentCount" bigint,
    "syncedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT sales_receipt_syncs_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_receipt_syncs_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT sales_receipt_syncs_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.sales_receipts (
    id text NOT NULL,
    "salesDate" text,
    "accountId" text,
    "shopName" text,
    "receiptNumber" text,
    "receiptType" text,
    "refundFor" text,
    "order" text,
    "receiptDate" text,
    "createdAt" text,
    "updatedAt" text,
    "cancelledAt" text,
    source text,
    "storeId" text,
    "employeeId" text,
    "customerId" text,
    "posDeviceId" text,
    "diningOption" text,
    "totalMoney" numeric,
    "totalTax" numeric,
    "totalDiscount" numeric,
    tip numeric,
    surcharge numeric,
    "pointsEarned" numeric,
    "pointsDeducted" numeric,
    "syncedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT sales_receipts_id_check CHECK ((id <> ''::text)),
    CONSTRAINT sales_receipts_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT sales_receipts_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.shipment_orders (
    id text NOT NULL,
    "shipmentId" text NOT NULL,
    "orderId" text NOT NULL,
    "createdAt" text,
    "updatedAt" text,
    "deletedAt" text,
    "createdBy" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT shipment_orders_id_check CHECK ((id <> ''::text)),
    CONSTRAINT shipment_orders_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT shipment_orders_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.shipments (
    id text NOT NULL,
    status text,
    carrier text,
    "poNumber" text,
    "shippingFee" numeric,
    remark text,
    "shippedAt" text,
    "deliveredAt" text,
    "createdAt" text,
    "updatedAt" text,
    "deletedAt" text,
    "createdBy" text,
    "shippingBillUrl" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT shipments_id_check CHECK ((id <> ''::text)),
    CONSTRAINT shipments_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT shipments_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.shops (
    id text NOT NULL,
    name text,
    active boolean,
    "loyverseAccountId" text,
    "createdAt" text,
    "updatedAt" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT shops_id_check CHECK ((id <> ''::text)),
    CONSTRAINT shops_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT shops_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.stock_adjustments (
    id text NOT NULL,
    "accountId" text,
    "shopName" text,
    date text,
    direction text,
    reason text,
    "employeeId" text,
    "employeeName" text,
    quantity numeric,
    "itemDescription" text,
    "photoUrl" text,
    note text,
    "reversesId" text,
    "replacesId" text,
    "createdAt" text,
    "createdBy" text,
    "notInLoyverse" boolean,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT stock_adjustments_id_check CHECK ((id <> ''::text)),
    CONSTRAINT stock_adjustments_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT stock_adjustments_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.stock_counts (
    id text NOT NULL,
    month text,
    "accountId" text,
    "shopName" text,
    "physicalCount" numeric,
    note text,
    "countedAt" text,
    "updatedAt" text,
    "updatedBy" text,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT stock_counts_id_check CHECK ((id <> ''::text)),
    CONSTRAINT stock_counts_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT stock_counts_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_migration.user_state (
    id text NOT NULL,
    "userId" text,
    flowname text,
    "referenceId" text,
    state text,
    "createdAt" text,
    "updatedAt" text,
    context jsonb,
    source_workbook text NOT NULL,
    source_row bigint NOT NULL,
    source_cells jsonb NOT NULL,
    CONSTRAINT user_state_id_check CHECK ((id <> ''::text)),
    CONSTRAINT user_state_source_cells_check CHECK ((jsonb_typeof(source_cells) = 'array'::text)),
    CONSTRAINT user_state_source_row_check CHECK ((source_row >= 2))
);

CREATE TABLE stock_operational.commands (
    actor text NOT NULL,
    kind text NOT NULL,
    key text NOT NULL,
    intent text NOT NULL,
    state text NOT NULL,
    response jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT commands_check CHECK ((((state = 'pending'::text) AND (response IS NULL) AND (completed_at IS NULL)) OR ((state = 'complete'::text) AND (response IS NOT NULL) AND (completed_at IS NOT NULL)))),
    CONSTRAINT commands_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'complete'::text])))
);

CREATE TABLE stock_operational.environment (
    singleton boolean DEFAULT true NOT NULL,
    isolation_id uuid DEFAULT gen_random_uuid() NOT NULL,
    purpose text DEFAULT 'isolated-staging'::text NOT NULL,
    CONSTRAINT environment_purpose_check CHECK ((purpose = ANY (ARRAY['isolated-staging'::text, 'production'::text]))),
    CONSTRAINT environment_singleton_check CHECK (singleton)
);

CREATE TABLE stock_operational.media (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider text NOT NULL,
    "providerFileId" text,
    "sourceUrl" text NOT NULL,
    "fileName" text,
    "mimeType" text,
    "sizeBytes" bigint,
    "createdBy" text,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT media_dates CHECK (((EXTRACT(year FROM "createdAt") >= (1)::numeric) AND (EXTRACT(year FROM "createdAt") <= (9999)::numeric) AND ((EXTRACT(year FROM "updatedAt") >= (1)::numeric) AND (EXTRACT(year FROM "updatedAt") <= (9999)::numeric)) AND (("deletedAt" IS NULL) OR ((EXTRACT(year FROM "deletedAt") >= (1)::numeric) AND (EXTRACT(year FROM "deletedAt") <= (9999)::numeric))))),
    CONSTRAINT media_location CHECK ((((provider = 'google_drive'::text) AND COALESCE(("providerFileId" ~ '^[A-Za-z0-9_-]+$'::text), false)) OR ((provider = 'external_url'::text) AND ("providerFileId" IS NULL)))),
    CONSTRAINT media_provider_check CHECK ((provider = ANY (ARRAY['google_drive'::text, 'external_url'::text]))),
    CONSTRAINT "media_sizeBytes_check" CHECK (("sizeBytes" >= 0)),
    CONSTRAINT "media_sourceUrl_check" CHECK ((length("sourceUrl") > 0))
);

CREATE TABLE stock_operational.movement_location_settings (
    singleton boolean DEFAULT true NOT NULL,
    "defaultSourceLocationId" bigint NOT NULL,
    CONSTRAINT movement_location_settings_singleton_check CHECK (singleton)
);

ALTER TABLE stock_operational.order_bills ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME stock_operational.order_bills_id_seq
    START WITH 2
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE stock_operational.order_items ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME stock_operational.order_items_id_seq
    START WITH 2
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stock_operational.products (
    id bigint NOT NULL,
    "productCode" text DEFAULT ''::text NOT NULL,
    "productName" text NOT NULL,
    variant text DEFAULT ''::text NOT NULL,
    "referenceImageMediaId" uuid,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp with time zone,
    "createdBy" text DEFAULT 'web'::text NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    CONSTRAINT "products_createdAt_check" CHECK (isfinite("createdAt")),
    CONSTRAINT "products_deletedAt_check" CHECK ((("deletedAt" IS NULL) OR isfinite("deletedAt"))),
    CONSTRAINT products_id_check CHECK ((id > 0)),
    CONSTRAINT "products_productCode_check" CHECK ((length("productCode") <= 100)),
    CONSTRAINT "products_productName_check" CHECK (((length(btrim("productName")) >= 1) AND (length(btrim("productName")) <= 200))),
    CONSTRAINT products_revision_check CHECK ((revision >= 0)),
    CONSTRAINT "products_updatedAt_check" CHECK (isfinite("updatedAt")),
    CONSTRAINT products_variant_check CHECK ((length(variant) <= 100))
);

ALTER TABLE stock_operational.products ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME stock_operational.products_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE stock_operational.revision (
    singleton boolean DEFAULT true NOT NULL,
    value bigint NOT NULL,
    CONSTRAINT revision_singleton_check CHECK (singleton),
    CONSTRAINT revision_value_check CHECK ((value >= 0))
);

CREATE TABLE stock_operational.side_effects (
    key text NOT NULL,
    state text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT side_effects_state_check CHECK ((state = ANY (ARRAY['sending'::text, 'done'::text, 'uncertain'::text])))
);

CREATE TABLE stock_operational.stock_locations (
    id bigint NOT NULL,
    name text NOT NULL,
    type stock_operational.stock_location_type NOT NULL,
    "shopId" text,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "deletedAt" timestamp with time zone,
    CONSTRAINT stock_location_shape_check CHECK ((((type = 'warehouse'::stock_operational.stock_location_type) AND ("shopId" IS NULL)) OR ((type = 'shop'::stock_operational.stock_location_type) AND ("shopId" IS NOT NULL)))),
    CONSTRAINT "stock_location_shape_createdAt_check" CHECK (isfinite("createdAt")),
    CONSTRAINT "stock_location_shape_deletedAt_check" CHECK ((("deletedAt" IS NULL) OR isfinite("deletedAt"))),
    CONSTRAINT stock_location_shape_id_check CHECK ((id > 0)),
    CONSTRAINT stock_location_shape_kind_check CHECK ((type = ANY (ARRAY['warehouse'::stock_operational.stock_location_type, 'shop'::stock_operational.stock_location_type]))),
    CONSTRAINT stock_location_shape_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 100)))
);

ALTER TABLE stock_operational.stock_locations ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME stock_operational.stock_locations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE stock_operational.user_state ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME stock_operational.user_state_id_seq
    START WITH 2
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE ONLY stock_configuration.loyverse_accounts
    ADD CONSTRAINT loyverse_accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_configuration.loyverse_accounts
    ADD CONSTRAINT "loyverse_accounts_sortOrder_key" UNIQUE ("sortOrder");

ALTER TABLE ONLY stock_migration.employee_advances
    ADD CONSTRAINT employee_advances_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.employee_compensations
    ADD CONSTRAINT employee_compensations_pkey PRIMARY KEY (migration_id);

ALTER TABLE ONLY stock_migration.employee_timesheets
    ADD CONSTRAINT employee_timesheets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.employees
    ADD CONSTRAINT employees_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.expense_categories
    ADD CONSTRAINT expense_categories_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.expenses
    ADD CONSTRAINT expenses_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.import_batches
    ADD CONSTRAINT import_batches_pkey PRIMARY KEY (checksum);

ALTER TABLE ONLY stock_migration.movement_details
    ADD CONSTRAINT movement_details_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.movements
    ADD CONSTRAINT movements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.order_bills
    ADD CONSTRAINT order_bills_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.order_items
    ADD CONSTRAINT order_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.payroll_settlements
    ADD CONSTRAINT payroll_settlements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.sales_profit_cost_overrides
    ADD CONSTRAINT sales_profit_cost_overrides_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.sales_receipt_items
    ADD CONSTRAINT sales_receipt_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.sales_receipt_payments
    ADD CONSTRAINT sales_receipt_payments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.sales_receipt_syncs
    ADD CONSTRAINT sales_receipt_syncs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.sales_receipts
    ADD CONSTRAINT sales_receipts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.shipment_orders
    ADD CONSTRAINT shipment_orders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.shipments
    ADD CONSTRAINT shipments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.shops
    ADD CONSTRAINT shops_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.stock_adjustments
    ADD CONSTRAINT stock_adjustments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.stock_counts
    ADD CONSTRAINT stock_counts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_migration.user_state
    ADD CONSTRAINT user_state_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.commands
    ADD CONSTRAINT commands_pkey PRIMARY KEY (actor, kind, key);

ALTER TABLE ONLY stock_operational.employee_advances
    ADD CONSTRAINT employee_advances_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.employee_compensations
    ADD CONSTRAINT employee_compensations_pkey PRIMARY KEY (migration_id);

ALTER TABLE ONLY stock_operational.employee_timesheets
    ADD CONSTRAINT employee_timesheets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.employees
    ADD CONSTRAINT employees_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.environment
    ADD CONSTRAINT environment_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY stock_operational.expense_categories
    ADD CONSTRAINT expense_categories_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.expenses
    ADD CONSTRAINT expenses_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.media
    ADD CONSTRAINT media_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.movement_details
    ADD CONSTRAINT movement_details_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.movement_location_settings
    ADD CONSTRAINT movement_location_settings_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY stock_operational.movements
    ADD CONSTRAINT movements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.order_bills
    ADD CONSTRAINT order_bills_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.order_items
    ADD CONSTRAINT order_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.payroll_settlements
    ADD CONSTRAINT payroll_settlements_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.revision
    ADD CONSTRAINT revision_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY stock_operational.sales_profit_cost_overrides
    ADD CONSTRAINT sales_profit_cost_overrides_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.sales_receipt_items
    ADD CONSTRAINT sales_receipt_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.sales_receipt_syncs
    ADD CONSTRAINT sales_receipt_syncs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.sales_receipts
    ADD CONSTRAINT sales_receipts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.shipment_orders
    ADD CONSTRAINT shipment_orders_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.shipments
    ADD CONSTRAINT shipments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.shops
    ADD CONSTRAINT shops_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.side_effects
    ADD CONSTRAINT side_effects_pkey PRIMARY KEY (key);

ALTER TABLE ONLY stock_operational.stock_adjustments
    ADD CONSTRAINT stock_adjustments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.stock_counts
    ADD CONSTRAINT stock_counts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.stock_locations
    ADD CONSTRAINT stock_locations_id_shop_key UNIQUE (id, "shopId");

ALTER TABLE ONLY stock_operational.stock_locations
    ADD CONSTRAINT stock_locations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_operational.user_state
    ADD CONSTRAINT user_state_pkey PRIMARY KEY (id);

CREATE INDEX "employee_advances_createdAt_idx" ON stock_migration.employee_advances USING btree ("createdAt");

CREATE INDEX "employee_advances_employeeId_idx" ON stock_migration.employee_advances USING btree ("employeeId");

CREATE INDEX "employee_advances_shopId_idx" ON stock_migration.employee_advances USING btree ("shopId");

CREATE UNIQUE INDEX employee_advances_source ON stock_migration.employee_advances USING btree (source_workbook, source_row);

CREATE INDEX "employee_compensations_createdAt_idx" ON stock_migration.employee_compensations USING btree ("createdAt");

CREATE INDEX "employee_compensations_effectiveFrom_idx" ON stock_migration.employee_compensations USING btree ("effectiveFrom");

CREATE INDEX "employee_compensations_employeeId_idx" ON stock_migration.employee_compensations USING btree ("employeeId");

CREATE UNIQUE INDEX employee_compensations_source ON stock_migration.employee_compensations USING btree (source_workbook, source_row);

CREATE INDEX "employee_timesheets_createdAt_idx" ON stock_migration.employee_timesheets USING btree ("createdAt");

CREATE INDEX "employee_timesheets_employeeId_idx" ON stock_migration.employee_timesheets USING btree ("employeeId");

CREATE INDEX "employee_timesheets_shopId_idx" ON stock_migration.employee_timesheets USING btree ("shopId");

CREATE UNIQUE INDEX employee_timesheets_source ON stock_migration.employee_timesheets USING btree (source_workbook, source_row);

CREATE INDEX "employees_createdAt_idx" ON stock_migration.employees USING btree ("createdAt");

CREATE UNIQUE INDEX employees_source ON stock_migration.employees USING btree (source_workbook, source_row);

CREATE INDEX "expense_categories_createdAt_idx" ON stock_migration.expense_categories USING btree ("createdAt");

CREATE UNIQUE INDEX expense_categories_source ON stock_migration.expense_categories USING btree (source_workbook, source_row);

CREATE INDEX "expenses_categoryId_idx" ON stock_migration.expenses USING btree ("categoryId");

CREATE INDEX "expenses_createdAt_idx" ON stock_migration.expenses USING btree ("createdAt");

CREATE INDEX expenses_month_idx ON stock_migration.expenses USING btree (month);

CREATE INDEX "expenses_shopId_idx" ON stock_migration.expenses USING btree ("shopId");

CREATE UNIQUE INDEX expenses_source ON stock_migration.expenses USING btree (source_workbook, source_row);

CREATE INDEX "movement_details_createdAt_idx" ON stock_migration.movement_details USING btree ("createdAt");

CREATE INDEX "movement_details_movementMasterId_idx" ON stock_migration.movement_details USING btree ("movementMasterId");

CREATE INDEX "movement_details_purchaseDetailId_idx" ON stock_migration.movement_details USING btree ("purchaseDetailId");

CREATE UNIQUE INDEX movement_details_source ON stock_migration.movement_details USING btree (source_workbook, source_row);

CREATE INDEX "movements_createdAt_idx" ON stock_migration.movements USING btree ("createdAt");

CREATE UNIQUE INDEX movements_source ON stock_migration.movements USING btree (source_workbook, source_row);

CREATE INDEX "order_bills_createdAt_idx" ON stock_migration.order_bills USING btree ("createdAt");

CREATE INDEX "order_bills_orderId_idx" ON stock_migration.order_bills USING btree ("orderId");

CREATE UNIQUE INDEX order_bills_source ON stock_migration.order_bills USING btree (source_workbook, source_row);

CREATE INDEX "order_items_createdAt_idx" ON stock_migration.order_items USING btree ("createdAt");

CREATE INDEX "order_items_orderId_idx" ON stock_migration.order_items USING btree ("orderId");

CREATE UNIQUE INDEX order_items_source ON stock_migration.order_items USING btree (source_workbook, source_row);

CREATE INDEX "orders_createdAt_idx" ON stock_migration.orders USING btree ("createdAt");

CREATE UNIQUE INDEX orders_source ON stock_migration.orders USING btree (source_workbook, source_row);

CREATE INDEX "payroll_settlements_createdAt_idx" ON stock_migration.payroll_settlements USING btree ("createdAt");

CREATE INDEX "payroll_settlements_employeeId_idx" ON stock_migration.payroll_settlements USING btree ("employeeId");

CREATE INDEX payroll_settlements_month_idx ON stock_migration.payroll_settlements USING btree (month);

CREATE UNIQUE INDEX payroll_settlements_source ON stock_migration.payroll_settlements USING btree (source_workbook, source_row);

CREATE INDEX "sales_profit_cost_overrides_accountId_idx" ON stock_migration.sales_profit_cost_overrides USING btree ("accountId");

CREATE INDEX "sales_profit_cost_overrides_createdAt_idx" ON stock_migration.sales_profit_cost_overrides USING btree ("createdAt");

CREATE INDEX sales_profit_cost_overrides_month_idx ON stock_migration.sales_profit_cost_overrides USING btree (month);

CREATE UNIQUE INDEX sales_profit_cost_overrides_source ON stock_migration.sales_profit_cost_overrides USING btree (source_workbook, source_row);

CREATE INDEX "sales_receipt_items_receiptId_idx" ON stock_migration.sales_receipt_items USING btree ("receiptId");

CREATE UNIQUE INDEX sales_receipt_items_source ON stock_migration.sales_receipt_items USING btree (source_workbook, source_row);

CREATE INDEX "sales_receipt_payments_receiptId_idx" ON stock_migration.sales_receipt_payments USING btree ("receiptId");

CREATE UNIQUE INDEX sales_receipt_payments_source ON stock_migration.sales_receipt_payments USING btree (source_workbook, source_row);

CREATE INDEX "sales_receipt_syncs_accountId_idx" ON stock_migration.sales_receipt_syncs USING btree ("accountId");

CREATE INDEX "sales_receipt_syncs_salesDate_idx" ON stock_migration.sales_receipt_syncs USING btree ("salesDate");

CREATE UNIQUE INDEX sales_receipt_syncs_source ON stock_migration.sales_receipt_syncs USING btree (source_workbook, source_row);

CREATE INDEX "sales_receipts_accountId_idx" ON stock_migration.sales_receipts USING btree ("accountId");

CREATE INDEX "sales_receipts_createdAt_idx" ON stock_migration.sales_receipts USING btree ("createdAt");

CREATE INDEX "sales_receipts_salesDate_idx" ON stock_migration.sales_receipts USING btree ("salesDate");

CREATE UNIQUE INDEX sales_receipts_source ON stock_migration.sales_receipts USING btree (source_workbook, source_row);

CREATE INDEX "shipment_orders_createdAt_idx" ON stock_migration.shipment_orders USING btree ("createdAt");

CREATE INDEX "shipment_orders_orderId_idx" ON stock_migration.shipment_orders USING btree ("orderId");

CREATE INDEX "shipment_orders_shipmentId_idx" ON stock_migration.shipment_orders USING btree ("shipmentId");

CREATE UNIQUE INDEX shipment_orders_source ON stock_migration.shipment_orders USING btree (source_workbook, source_row);

CREATE INDEX "shipments_createdAt_idx" ON stock_migration.shipments USING btree ("createdAt");

CREATE UNIQUE INDEX shipments_source ON stock_migration.shipments USING btree (source_workbook, source_row);

CREATE INDEX "shops_createdAt_idx" ON stock_migration.shops USING btree ("createdAt");

CREATE UNIQUE INDEX shops_source ON stock_migration.shops USING btree (source_workbook, source_row);

CREATE INDEX "stock_adjustments_accountId_idx" ON stock_migration.stock_adjustments USING btree ("accountId");

CREATE INDEX "stock_adjustments_createdAt_idx" ON stock_migration.stock_adjustments USING btree ("createdAt");

CREATE INDEX "stock_adjustments_employeeId_idx" ON stock_migration.stock_adjustments USING btree ("employeeId");

CREATE INDEX "stock_adjustments_replacesId_idx" ON stock_migration.stock_adjustments USING btree ("replacesId");

CREATE INDEX "stock_adjustments_reversesId_idx" ON stock_migration.stock_adjustments USING btree ("reversesId");

CREATE UNIQUE INDEX stock_adjustments_source ON stock_migration.stock_adjustments USING btree (source_workbook, source_row);

CREATE INDEX "stock_counts_accountId_idx" ON stock_migration.stock_counts USING btree ("accountId");

CREATE INDEX stock_counts_month_idx ON stock_migration.stock_counts USING btree (month);

CREATE UNIQUE INDEX stock_counts_source ON stock_migration.stock_counts USING btree (source_workbook, source_row);

CREATE INDEX "user_state_createdAt_idx" ON stock_migration.user_state USING btree ("createdAt");

CREATE UNIQUE INDEX user_state_source ON stock_migration.user_state USING btree (source_workbook, source_row);

CREATE UNIQUE INDEX active_order_shipment ON stock_operational.shipment_orders USING btree ("orderId") WHERE ("deletedAt" IS NULL);

CREATE UNIQUE INDEX adjustment_replacement ON stock_operational.stock_adjustments USING btree ("replacesId") WHERE ("replacesId" IS NOT NULL);

CREATE UNIQUE INDEX adjustment_reversal ON stock_operational.stock_adjustments USING btree ("reversesId") WHERE ("reversesId" IS NOT NULL);

CREATE INDEX "employee_advances_createdAt_idx" ON stock_operational.employee_advances USING btree ("createdAt");

CREATE INDEX "employee_advances_employeeId_idx" ON stock_operational.employee_advances USING btree ("employeeId");

CREATE INDEX "employee_advances_shopId_idx" ON stock_operational.employee_advances USING btree ("shopId");

CREATE INDEX "employee_compensations_createdAt_idx" ON stock_operational.employee_compensations USING btree ("createdAt");

CREATE INDEX "employee_compensations_effectiveFrom_idx" ON stock_operational.employee_compensations USING btree ("effectiveFrom");

CREATE INDEX "employee_compensations_employeeId_idx" ON stock_operational.employee_compensations USING btree ("employeeId");

CREATE INDEX "employee_timesheets_createdAt_idx" ON stock_operational.employee_timesheets USING btree ("createdAt");

CREATE INDEX "employee_timesheets_employeeId_idx" ON stock_operational.employee_timesheets USING btree ("employeeId");

CREATE INDEX "employee_timesheets_shopId_idx" ON stock_operational.employee_timesheets USING btree ("shopId");

CREATE INDEX "employees_createdAt_idx" ON stock_operational.employees USING btree ("createdAt");

CREATE INDEX "expense_categories_createdAt_idx" ON stock_operational.expense_categories USING btree ("createdAt");

CREATE INDEX "expenses_categoryId_idx" ON stock_operational.expenses USING btree ("categoryId");

CREATE INDEX "expenses_createdAt_idx" ON stock_operational.expenses USING btree ("createdAt");

CREATE INDEX expenses_month_idx ON stock_operational.expenses USING btree (month);

CREATE INDEX "expenses_shopId_idx" ON stock_operational.expenses USING btree ("shopId");

CREATE UNIQUE INDEX media_provider_file ON stock_operational.media USING btree (provider, "providerFileId") WHERE ("providerFileId" IS NOT NULL);

CREATE UNIQUE INDEX media_source_url ON stock_operational.media USING btree (md5("sourceUrl"));

CREATE INDEX "movement_details_createdAt_idx" ON stock_operational.movement_details USING btree ("createdAt");

CREATE INDEX movement_details_from_location ON stock_operational.movement_details USING btree ("fromLocationId");

CREATE INDEX movement_details_media_ref ON stock_operational.movement_details USING btree ("productImageMediaId") WHERE ("productImageMediaId" IS NOT NULL);

CREATE INDEX "movement_details_movementMasterId_idx" ON stock_operational.movement_details USING btree ("movementMasterId");

CREATE INDEX movement_details_shop ON stock_operational.movement_details USING btree ("shopId");

CREATE INDEX movement_details_to_location ON stock_operational.movement_details USING btree ("toLocationId");

CREATE INDEX "movements_createdAt_idx" ON stock_operational.movements USING btree ("createdAt");

CREATE INDEX "order_bills_createdAt_idx" ON stock_operational.order_bills USING btree ("createdAt");

CREATE INDEX order_bills_media_ref ON stock_operational.order_bills USING btree ("imageMediaId") WHERE ("imageMediaId" IS NOT NULL);

CREATE INDEX "order_bills_orderId_idx" ON stock_operational.order_bills USING btree ("orderId");

CREATE INDEX "order_items_createdAt_idx" ON stock_operational.order_items USING btree ("createdAt");

CREATE INDEX order_items_media_ref ON stock_operational.order_items USING btree ("imageMediaId") WHERE ("imageMediaId" IS NOT NULL);

CREATE INDEX "order_items_orderId_idx" ON stock_operational.order_items USING btree ("orderId");

CREATE INDEX order_items_product ON stock_operational.order_items USING btree ("productId");

CREATE INDEX "orders_createdAt_idx" ON stock_operational.orders USING btree ("createdAt");

CREATE UNIQUE INDEX override_month_account ON stock_operational.sales_profit_cost_overrides USING btree (month, "accountId") WHERE ("deletedAt" IS NULL);

CREATE INDEX "payroll_settlements_createdAt_idx" ON stock_operational.payroll_settlements USING btree ("createdAt");

CREATE INDEX "payroll_settlements_employeeId_idx" ON stock_operational.payroll_settlements USING btree ("employeeId");

CREATE INDEX payroll_settlements_month_idx ON stock_operational.payroll_settlements USING btree (month);

CREATE INDEX products_code_search ON stock_operational.products USING btree (lower("productCode") text_pattern_ops) WHERE ("deletedAt" IS NULL);

CREATE INDEX products_name_search ON stock_operational.products USING btree (lower("productName") text_pattern_ops) WHERE ("deletedAt" IS NULL);

CREATE INDEX products_reference_media ON stock_operational.products USING btree ("referenceImageMediaId");

CREATE INDEX "sales_profit_cost_overrides_accountId_idx" ON stock_operational.sales_profit_cost_overrides USING btree ("accountId");

CREATE INDEX "sales_profit_cost_overrides_createdAt_idx" ON stock_operational.sales_profit_cost_overrides USING btree ("createdAt");

CREATE INDEX sales_profit_cost_overrides_month_idx ON stock_operational.sales_profit_cost_overrides USING btree (month);

CREATE INDEX "sales_receipt_items_receiptId_idx" ON stock_operational.sales_receipt_items USING btree ("receiptId");

CREATE INDEX "sales_receipt_syncs_accountId_idx" ON stock_operational.sales_receipt_syncs USING btree ("accountId");

CREATE INDEX "sales_receipt_syncs_salesDate_idx" ON stock_operational.sales_receipt_syncs USING btree ("salesDate");

CREATE INDEX "sales_receipts_accountId_idx" ON stock_operational.sales_receipts USING btree ("accountId");

CREATE INDEX "sales_receipts_createdAt_idx" ON stock_operational.sales_receipts USING btree ("createdAt");

CREATE INDEX "sales_receipts_salesDate_idx" ON stock_operational.sales_receipts USING btree ("salesDate");

CREATE UNIQUE INDEX settlement_employee_month ON stock_operational.payroll_settlements USING btree ("employeeId", month) WHERE ("deletedAt" IS NULL);

CREATE INDEX "shipment_orders_createdAt_idx" ON stock_operational.shipment_orders USING btree ("createdAt");

CREATE INDEX "shipment_orders_orderId_idx" ON stock_operational.shipment_orders USING btree ("orderId");

CREATE INDEX "shipment_orders_shipmentId_idx" ON stock_operational.shipment_orders USING btree ("shipmentId");

CREATE INDEX "shipments_createdAt_idx" ON stock_operational.shipments USING btree ("createdAt");

CREATE INDEX shipments_media_ref ON stock_operational.shipments USING btree ("shippingBillMediaId") WHERE ("shippingBillMediaId" IS NOT NULL);

CREATE UNIQUE INDEX shop_account ON stock_operational.shops USING btree ("loyverseAccountId") WHERE (("loyverseAccountId" IS NOT NULL) AND ("deletedAt" IS NULL));

CREATE INDEX "shops_createdAt_idx" ON stock_operational.shops USING btree ("createdAt");

CREATE INDEX "stock_adjustments_accountId_idx" ON stock_operational.stock_adjustments USING btree ("accountId");

CREATE INDEX "stock_adjustments_createdAt_idx" ON stock_operational.stock_adjustments USING btree ("createdAt");

CREATE INDEX "stock_adjustments_employeeId_idx" ON stock_operational.stock_adjustments USING btree ("employeeId");

CREATE INDEX stock_adjustments_media_ref ON stock_operational.stock_adjustments USING btree ("photoMediaId") WHERE ("photoMediaId" IS NOT NULL);

CREATE INDEX "stock_adjustments_replacesId_idx" ON stock_operational.stock_adjustments USING btree ("replacesId");

CREATE INDEX "stock_adjustments_reversesId_idx" ON stock_operational.stock_adjustments USING btree ("reversesId");

CREATE UNIQUE INDEX stock_count_month_account ON stock_operational.stock_counts USING btree (month, "accountId") WHERE ("deletedAt" IS NULL);

CREATE INDEX "stock_counts_accountId_idx" ON stock_operational.stock_counts USING btree ("accountId");

CREATE INDEX stock_counts_month_idx ON stock_operational.stock_counts USING btree (month);

CREATE UNIQUE INDEX stock_locations_name ON stock_operational.stock_locations USING btree (lower(name));

CREATE UNIQUE INDEX stock_locations_shop ON stock_operational.stock_locations USING btree ("shopId") WHERE ("shopId" IS NOT NULL);

CREATE INDEX "user_state_createdAt_idx" ON stock_operational.user_state USING btree ("createdAt");

CREATE TRIGGER touch_account_timestamp BEFORE UPDATE ON stock_configuration.loyverse_accounts FOR EACH ROW EXECUTE FUNCTION stock_configuration.touch_account_timestamp();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.employee_advances FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.employee_compensations FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.employee_timesheets FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.employees FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.expense_categories FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.expenses FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.import_batches FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.movement_details FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.movements FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.order_bills FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.order_items FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.orders FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.payroll_settlements FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.sales_profit_cost_overrides FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.sales_receipt_items FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.sales_receipt_payments FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.sales_receipt_syncs FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.sales_receipts FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.shipment_orders FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.shipments FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.shops FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.stock_adjustments FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.stock_counts FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_rows BEFORE DELETE OR UPDATE ON stock_migration.user_state FOR EACH ROW EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.employee_advances FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.employee_compensations FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.employee_timesheets FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.employees FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.expense_categories FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.expenses FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.import_batches FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.movement_details FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.movements FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.order_bills FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.order_items FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.orders FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.payroll_settlements FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.sales_profit_cost_overrides FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.sales_receipt_items FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.sales_receipt_payments FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.sales_receipt_syncs FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.sales_receipts FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.shipment_orders FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.shipments FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.shops FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.stock_adjustments FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.stock_counts FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER immutable_table BEFORE TRUNCATE ON stock_migration.user_state FOR EACH STATEMENT EXECUTE FUNCTION stock_migration.reject_mutation();

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.employee_advances FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'employeeId', 'shopId', 'requestedDate', 'payrollMonth', 'status', 'paidDate', 'reference', 'note');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.employee_compensations FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('migration_id', 'employeeId', 'updatedBy', 'effectiveFrom', 'compensationType', 'commissionType');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.employee_timesheets FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'employeeId', 'shopId', 'status', 'workdayType');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.employees FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'name', 'phone', 'status', 'hiredDate', 'terminatedDate', 'createdBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.expense_categories FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'name');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.expenses FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'month', 'expenseDate', 'shopId', 'scope', 'categoryId', 'name', 'note', 'createdBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.movement_details FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'movementMasterId', 'shopName', 'remark', 'fromLocation', 'toLocation', 'productImageUrl', 'purchaseDetailId', 'status');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.movements FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'userId', 'packingDate', 'deliverDateTime', 'status');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.order_bills FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'orderId', 'imageUrl', 'createdBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.order_items FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'orderId', 'imageUrl', 'productCode', 'createdBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.orders FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'status', 'seller', 'remark', 'createdBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.payroll_settlements FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'employeeId', 'month', 'paidDate', 'reference');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.products FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.sales_profit_cost_overrides FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'month', 'accountId', 'note', 'createdBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.sales_receipt_items FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'receiptId', 'lineItemId', 'itemId', 'variantId', 'itemName', 'variantName', 'sku', 'lineNote', 'syncedAt');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.sales_receipt_syncs FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'salesDate', 'accountId', 'shopName', 'status', 'syncedAt');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.sales_receipts FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'salesDate', 'accountId', 'shopName', 'receiptNumber', 'receiptType', 'refundFor', 'order', 'receiptDate', 'cancelledAt', 'source', 'storeId', 'employeeId', 'customerId', 'posDeviceId', 'diningOption', 'syncedAt');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.shipment_orders FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'shipmentId', 'orderId', 'createdBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.shipments FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'status', 'carrier', 'poNumber', 'remark', 'shippedAt', 'deliveredAt', 'createdBy', 'shippingBillUrl');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.shops FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'name', 'loyverseAccountId');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.stock_adjustments FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'accountId', 'shopName', 'date', 'direction', 'reason', 'employeeId', 'employeeName', 'itemDescription', 'photoUrl', 'note', 'reversesId', 'replacesId', 'createdBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.stock_counts FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'month', 'accountId', 'shopName', 'note', 'countedAt', 'updatedBy');

CREATE TRIGGER a_validate BEFORE INSERT OR UPDATE ON stock_operational.user_state FOR EACH ROW EXECUTE FUNCTION stock_operational.prepare_record_write('id', 'id', 'userId', 'flowname', 'referenceId', 'state');

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.employee_advances FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.employee_compensations FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.employee_timesheets FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.employees FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.expense_categories FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.expenses FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.movement_details FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.movements FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.order_bills FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.order_items FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.orders FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.payroll_settlements FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.products FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.sales_profit_cost_overrides FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.sales_receipt_items FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.sales_receipt_syncs FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.sales_receipts FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.shipment_orders FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.shipments FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.shops FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.stock_adjustments FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.stock_counts FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT ON stock_operational.stock_locations FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER advance_revision AFTER INSERT OR DELETE OR UPDATE ON stock_operational.user_state FOR EACH STATEMENT EXECUTE FUNCTION stock_operational.advance_revision();

CREATE TRIGGER b_media_reference BEFORE INSERT OR UPDATE OF "productImageMediaId" ON stock_operational.movement_details FOR EACH ROW EXECUTE FUNCTION stock_operational.bind_media_v1('productImageMediaId');

CREATE TRIGGER b_media_reference BEFORE INSERT OR UPDATE OF "imageMediaId" ON stock_operational.order_bills FOR EACH ROW EXECUTE FUNCTION stock_operational.bind_media_v1('imageMediaId');

CREATE TRIGGER b_media_reference BEFORE INSERT OR UPDATE OF "imageMediaId" ON stock_operational.order_items FOR EACH ROW EXECUTE FUNCTION stock_operational.bind_media_v1('imageMediaId');

CREATE TRIGGER b_media_reference BEFORE INSERT OR UPDATE OF "shippingBillMediaId" ON stock_operational.shipments FOR EACH ROW EXECUTE FUNCTION stock_operational.bind_media_v1('shippingBillMediaId');

CREATE TRIGGER b_media_reference BEFORE INSERT OR UPDATE OF "photoMediaId" ON stock_operational.stock_adjustments FOR EACH ROW EXECUTE FUNCTION stock_operational.bind_media_v1('photoMediaId');

CREATE TRIGGER media_guard BEFORE UPDATE ON stock_operational.media FOR EACH ROW EXECUTE FUNCTION stock_operational.guard_media_v1();

ALTER TABLE ONLY stock_migration.employee_advances
    ADD CONSTRAINT "employee_advances_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_migration.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.employee_advances
    ADD CONSTRAINT "employee_advances_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES stock_migration.shops(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.employee_compensations
    ADD CONSTRAINT "employee_compensations_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_migration.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.employee_timesheets
    ADD CONSTRAINT "employee_timesheets_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_migration.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.expenses
    ADD CONSTRAINT "expenses_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES stock_migration.expense_categories(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.expenses
    ADD CONSTRAINT "expenses_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES stock_migration.shops(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.movement_details
    ADD CONSTRAINT "movement_details_movementMasterId_fkey" FOREIGN KEY ("movementMasterId") REFERENCES stock_migration.movements(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.movement_details
    ADD CONSTRAINT "movement_details_purchaseDetailId_fkey" FOREIGN KEY ("purchaseDetailId") REFERENCES stock_migration.order_items(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.order_bills
    ADD CONSTRAINT "order_bills_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES stock_migration.orders(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.order_items
    ADD CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES stock_migration.orders(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.payroll_settlements
    ADD CONSTRAINT "payroll_settlements_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_migration.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.sales_receipt_items
    ADD CONSTRAINT "sales_receipt_items_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES stock_migration.sales_receipts(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.sales_receipt_payments
    ADD CONSTRAINT "sales_receipt_payments_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES stock_migration.sales_receipts(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.shipment_orders
    ADD CONSTRAINT "shipment_orders_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES stock_migration.orders(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.shipment_orders
    ADD CONSTRAINT "shipment_orders_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES stock_migration.shipments(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.stock_adjustments
    ADD CONSTRAINT "stock_adjustments_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_migration.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.stock_adjustments
    ADD CONSTRAINT "stock_adjustments_replacesId_fkey" FOREIGN KEY ("replacesId") REFERENCES stock_migration.stock_adjustments(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_migration.stock_adjustments
    ADD CONSTRAINT "stock_adjustments_reversesId_fkey" FOREIGN KEY ("reversesId") REFERENCES stock_migration.stock_adjustments(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.employee_advances
    ADD CONSTRAINT "employee_advances_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_operational.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.employee_advances
    ADD CONSTRAINT "employee_advances_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES stock_operational.shops(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.employee_compensations
    ADD CONSTRAINT "employee_compensations_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_operational.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.employee_timesheets
    ADD CONSTRAINT "employee_timesheets_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_operational.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.expenses
    ADD CONSTRAINT "expenses_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES stock_operational.expense_categories(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.expenses
    ADD CONSTRAINT "expenses_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES stock_operational.shops(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.movement_details
    ADD CONSTRAINT "movement_details_fromLocationId_fkey" FOREIGN KEY ("fromLocationId") REFERENCES stock_operational.stock_locations(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.movement_details
    ADD CONSTRAINT "movement_details_movementMasterId_fkey" FOREIGN KEY ("movementMasterId") REFERENCES stock_operational.movements(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.movement_details
    ADD CONSTRAINT "movement_details_productImageMediaId_fkey" FOREIGN KEY ("productImageMediaId") REFERENCES stock_operational.media(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.movement_details
    ADD CONSTRAINT "movement_details_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES stock_operational.shops(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.movement_details
    ADD CONSTRAINT movement_location_destination FOREIGN KEY ("toLocationId", "shopId") REFERENCES stock_operational.stock_locations(id, "shopId") ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.movement_location_settings
    ADD CONSTRAINT "movement_location_settings_defaultSourceLocationId_fkey" FOREIGN KEY ("defaultSourceLocationId") REFERENCES stock_operational.stock_locations(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.order_bills
    ADD CONSTRAINT "order_bills_imageMediaId_fkey" FOREIGN KEY ("imageMediaId") REFERENCES stock_operational.media(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.order_bills
    ADD CONSTRAINT "order_bills_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES stock_operational.orders(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.order_items
    ADD CONSTRAINT "order_items_imageMediaId_fkey" FOREIGN KEY ("imageMediaId") REFERENCES stock_operational.media(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.order_items
    ADD CONSTRAINT "order_items_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES stock_operational.orders(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.order_items
    ADD CONSTRAINT "order_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES stock_operational.products(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.payroll_settlements
    ADD CONSTRAINT "payroll_settlements_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_operational.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.products
    ADD CONSTRAINT "products_referenceImageMediaId_fkey" FOREIGN KEY ("referenceImageMediaId") REFERENCES stock_operational.media(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.sales_receipt_items
    ADD CONSTRAINT "sales_receipt_items_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES stock_operational.sales_receipts(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.shipment_orders
    ADD CONSTRAINT "shipment_orders_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES stock_operational.orders(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.shipment_orders
    ADD CONSTRAINT "shipment_orders_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES stock_operational.shipments(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.shipments
    ADD CONSTRAINT "shipments_shippingBillMediaId_fkey" FOREIGN KEY ("shippingBillMediaId") REFERENCES stock_operational.media(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.stock_adjustments
    ADD CONSTRAINT "stock_adjustments_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES stock_operational.employees(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.stock_adjustments
    ADD CONSTRAINT "stock_adjustments_photoMediaId_fkey" FOREIGN KEY ("photoMediaId") REFERENCES stock_operational.media(id) ON DELETE RESTRICT;

ALTER TABLE ONLY stock_operational.stock_adjustments
    ADD CONSTRAINT "stock_adjustments_replacesId_fkey" FOREIGN KEY ("replacesId") REFERENCES stock_operational.stock_adjustments(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.stock_adjustments
    ADD CONSTRAINT "stock_adjustments_reversesId_fkey" FOREIGN KEY ("reversesId") REFERENCES stock_operational.stock_adjustments(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY stock_operational.stock_locations
    ADD CONSTRAINT "stock_locations_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES stock_operational.shops(id) ON DELETE RESTRICT;

ALTER TABLE stock_configuration.loyverse_accounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY metadata_read ON stock_configuration.loyverse_accounts FOR SELECT TO stock_prod_reader USING (true);

CREATE POLICY recovery_read ON stock_configuration.loyverse_accounts FOR SELECT TO stock_prod_backup USING (true);

CREATE POLICY runtime_read ON stock_configuration.loyverse_accounts FOR SELECT TO stock_runtime USING (true);

ALTER TABLE stock_migration.employee_advances ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.employee_compensations ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.employee_timesheets ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.employees ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.expense_categories ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.expenses ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.import_batches ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.movement_details ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.movements ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.order_bills ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.order_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.orders ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.payroll_settlements ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.sales_profit_cost_overrides ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.sales_receipt_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.sales_receipt_payments ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.sales_receipt_syncs ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.sales_receipts ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.shipment_orders ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.shipments ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.shops ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.stock_adjustments ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.stock_counts ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_migration.user_state ENABLE ROW LEVEL SECURITY;

CREATE POLICY command_finish ON stock_operational.commands FOR UPDATE TO stock_runtime USING ((state = 'pending'::text)) WITH CHECK (((state = 'complete'::text) AND (response IS NOT NULL)));

CREATE POLICY command_read ON stock_operational.commands FOR SELECT TO stock_runtime USING (true);

CREATE POLICY command_start ON stock_operational.commands FOR INSERT TO stock_runtime WITH CHECK (((state = 'pending'::text) AND (response IS NULL)));

ALTER TABLE stock_operational.commands ENABLE ROW LEVEL SECURITY;

CREATE POLICY effect_finish ON stock_operational.side_effects FOR UPDATE TO stock_runtime USING ((state = 'sending'::text)) WITH CHECK ((state = ANY (ARRAY['done'::text, 'uncertain'::text])));

CREATE POLICY effect_read ON stock_operational.side_effects FOR SELECT TO stock_runtime USING (true);

CREATE POLICY effect_start ON stock_operational.side_effects FOR INSERT TO stock_runtime WITH CHECK ((state = 'sending'::text));

ALTER TABLE stock_operational.employee_advances ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.employee_compensations ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.employee_timesheets ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.employees ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.environment ENABLE ROW LEVEL SECURITY;

CREATE POLICY environment_read ON stock_operational.environment FOR SELECT TO stock_runtime USING (true);

ALTER TABLE stock_operational.expense_categories ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.expenses ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.media ENABLE ROW LEVEL SECURITY;

CREATE POLICY media_runtime_insert ON stock_operational.media FOR INSERT TO stock_runtime WITH CHECK (("deletedAt" IS NULL));

CREATE POLICY media_runtime_read ON stock_operational.media FOR SELECT TO stock_runtime USING (true);

CREATE POLICY media_runtime_update ON stock_operational.media FOR UPDATE TO stock_runtime USING (("deletedAt" IS NULL)) WITH CHECK (("deletedAt" IS NULL));

ALTER TABLE stock_operational.movement_details ENABLE ROW LEVEL SECURITY;

CREATE POLICY movement_location_read ON stock_operational.movement_location_settings FOR SELECT TO stock_runtime USING (true);

ALTER TABLE stock_operational.movement_location_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY movement_location_stock_prod_backup ON stock_operational.movement_location_settings FOR SELECT TO stock_prod_backup USING (true);

CREATE POLICY movement_location_stock_prod_reader ON stock_operational.movement_location_settings FOR SELECT TO stock_prod_reader USING (true);

ALTER TABLE stock_operational.movements ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.order_bills ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.order_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.orders ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.payroll_settlements ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.products ENABLE ROW LEVEL SECURITY;

CREATE POLICY products_runtime ON stock_operational.products TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY products_stock_prod_backup ON stock_operational.products FOR SELECT TO stock_prod_backup USING (true);

CREATE POLICY products_stock_prod_reader ON stock_operational.products FOR SELECT TO stock_prod_reader USING (true);

ALTER TABLE stock_operational.revision ENABLE ROW LEVEL SECURITY;

CREATE POLICY revision_advance ON stock_operational.revision FOR UPDATE TO stock_runtime USING (singleton) WITH CHECK (singleton);

CREATE POLICY revision_read ON stock_operational.revision FOR SELECT TO stock_runtime USING (true);

CREATE POLICY runtime_access ON stock_operational.employee_advances TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.employee_compensations TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.employee_timesheets TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.employees TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.expense_categories TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.expenses TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.movement_details TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.movements TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.order_bills TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.order_items TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.orders TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.payroll_settlements TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.sales_profit_cost_overrides TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.sales_receipt_items TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.sales_receipt_syncs TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.sales_receipts TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.shipment_orders TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.shipments TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.shops TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.stock_adjustments TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.stock_counts TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY runtime_access ON stock_operational.user_state TO stock_runtime USING (true) WITH CHECK (true);

ALTER TABLE stock_operational.sales_profit_cost_overrides ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.sales_receipt_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.sales_receipt_syncs ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.sales_receipts ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.shipment_orders ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.shipments ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.shops ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.side_effects ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.stock_adjustments ENABLE ROW LEVEL SECURITY;

ALTER TABLE stock_operational.stock_counts ENABLE ROW LEVEL SECURITY;

CREATE POLICY stock_location_insert ON stock_operational.stock_locations FOR INSERT TO stock_runtime WITH CHECK (true);

CREATE POLICY stock_location_lock ON stock_operational.stock_locations FOR UPDATE TO stock_runtime USING (true) WITH CHECK (true);

CREATE POLICY stock_location_read ON stock_operational.stock_locations FOR SELECT TO stock_runtime USING (true);

ALTER TABLE stock_operational.stock_locations ENABLE ROW LEVEL SECURITY;

CREATE POLICY stock_locations_stock_prod_backup ON stock_operational.stock_locations FOR SELECT TO stock_prod_backup USING (true);

CREATE POLICY stock_locations_stock_prod_reader ON stock_operational.stock_locations FOR SELECT TO stock_prod_reader USING (true);

ALTER TABLE stock_operational.user_state ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA stock_configuration TO stock_runtime;
GRANT USAGE ON SCHEMA stock_configuration TO stock_prod_reader;
GRANT USAGE ON SCHEMA stock_configuration TO stock_prod_backup;

GRANT USAGE ON SCHEMA stock_migration TO stock_prod_backup;

GRANT USAGE ON SCHEMA stock_operational TO stock_runtime;
GRANT USAGE ON SCHEMA stock_operational TO stock_prod_backup;

REVOKE ALL ON TYPE stock_operational.stock_location_type FROM PUBLIC;
GRANT ALL ON TYPE stock_operational.stock_location_type TO stock_runtime;
GRANT ALL ON TYPE stock_operational.stock_location_type TO stock_prod_reader;
GRANT ALL ON TYPE stock_operational.stock_location_type TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_configuration.touch_account_timestamp() FROM PUBLIC;

REVOKE ALL ON FUNCTION stock_migration.reject_mutation() FROM PUBLIC;

REVOKE ALL ON FUNCTION stock_operational.advance_revision() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.advance_revision() TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.bind_media_v1() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.bind_media_v1() TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.created_at_timestamp(value text) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.created_at_timestamp(value text) TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.guard_media_v1() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.guard_media_v1() TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.lexeme_mapping_contract_v1() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.lexeme_mapping_contract_v1() TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.lexeme_mapping_contract_v1() TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.media_catalog_v1() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.media_catalog_v1() TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.media_for_location_v1(p_provider text, p_file_id text, p_url text) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.media_for_location_v1(p_provider text, p_file_id text, p_url text) TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.media_location_v1(url text) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.media_location_v1(url text) TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.media_record_contract_v1() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.media_record_contract_v1() TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.media_record_contract_v1() TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.media_ref_for_url_v1(url text) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.media_ref_for_url_v1(url text) TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.media_url_v1(media_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.media_url_v1(media_id uuid) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.media_url_v1(media_id uuid) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.native_timestamp_input(value text) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.native_timestamp_input(value text) TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.native_timestamp_text(value timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.native_timestamp_text(value timestamp with time zone) TO pg_read_all_data;
GRANT ALL ON FUNCTION stock_operational.native_timestamp_text(value timestamp with time zone) TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.prepare_record_write() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.prepare_record_write() TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.receipt_payment_storage_v1() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.receipt_payment_storage_v1() TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.receipt_payment_storage_v1() TO stock_prod_reader;
GRANT ALL ON FUNCTION stock_operational.receipt_payment_storage_v1() TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.soft_delete_contract_v1() FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.soft_delete_contract_v1() TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.soft_delete_contract_v1() TO pg_read_all_data;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.employee_advances TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.employee_advances TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_employee_advances(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_employee_advances(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT ON TABLE stock_operational.employee_compensations TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.employee_compensations TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_employee_compensations(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_employee_compensations(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.employee_timesheets TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.employee_timesheets TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_employee_timesheets(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_employee_timesheets(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.employees TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.employees TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_employees(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_employees(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.expense_categories TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.expense_categories TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_expense_categories(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_expense_categories(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.expenses TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.expenses TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_expenses(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_expenses(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT ON TABLE stock_operational.movement_details TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.movement_details TO stock_prod_backup;

GRANT UPDATE(id) ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("movementMasterId") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("shopName") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE(quantity) ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE(remark) ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("fromLocation") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("toLocation") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE(status) ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("createdAt") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("updatedAt") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("stockCounted") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("isNewArrival") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE(revision) ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("deletedAt") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT UPDATE("productImageMediaId") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT INSERT("shopId"),UPDATE("shopId") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT INSERT("fromLocationId") ON TABLE stock_operational.movement_details TO stock_runtime;

GRANT INSERT("toLocationId") ON TABLE stock_operational.movement_details TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.typed_input_movement_details(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_movement_details(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.movements TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.movements TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_movements(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_movements(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.order_bills TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.order_bills TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_order_bills(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_order_bills(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.order_items TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.order_items TO stock_prod_backup;

GRANT UPDATE("productId") ON TABLE stock_operational.order_items TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.typed_input_order_items(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_order_items(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.orders TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.orders TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_orders(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_orders(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT ON TABLE stock_operational.payroll_settlements TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.payroll_settlements TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_payroll_settlements(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_payroll_settlements(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.sales_profit_cost_overrides TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.sales_profit_cost_overrides TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_sales_profit_cost_overrides(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_sales_profit_cost_overrides(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT ON TABLE stock_operational.sales_receipt_items TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.sales_receipt_items TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_sales_receipt_items(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_sales_receipt_items(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT ON TABLE stock_operational.sales_receipt_syncs TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.sales_receipt_syncs TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_sales_receipt_syncs(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_sales_receipt_syncs(cells jsonb) TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.valid_receipt_payments_v1(value jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.valid_receipt_payments_v1(value jsonb) TO stock_runtime;

GRANT SELECT,INSERT ON TABLE stock_operational.sales_receipts TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.sales_receipts TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_sales_receipts(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_sales_receipts(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.shipment_orders TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.shipment_orders TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_shipment_orders(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_shipment_orders(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.shipments TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.shipments TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_shipments(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_shipments(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.shops TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.shops TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_shops(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_shops(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT ON TABLE stock_operational.stock_adjustments TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.stock_adjustments TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_stock_adjustments(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_stock_adjustments(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.stock_counts TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.stock_counts TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_stock_counts(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_stock_counts(cells jsonb) TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.user_state TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.user_state TO stock_prod_backup;

REVOKE ALL ON FUNCTION stock_operational.typed_input_user_state(cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_input_user_state(cells jsonb) TO stock_runtime;

REVOKE ALL ON FUNCTION stock_operational.typed_project_employee_advances(r stock_operational.employee_advances) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_employee_advances(r stock_operational.employee_advances) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_employee_advances(r stock_operational.employee_advances) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_employee_compensations(r stock_operational.employee_compensations) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_employee_compensations(r stock_operational.employee_compensations) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_employee_compensations(r stock_operational.employee_compensations) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_employee_timesheets(r stock_operational.employee_timesheets) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_employee_timesheets(r stock_operational.employee_timesheets) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_employee_timesheets(r stock_operational.employee_timesheets) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_employees(r stock_operational.employees) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_employees(r stock_operational.employees) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_employees(r stock_operational.employees) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_expense_categories(r stock_operational.expense_categories) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_expense_categories(r stock_operational.expense_categories) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_expense_categories(r stock_operational.expense_categories) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_expenses(r stock_operational.expenses) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_expenses(r stock_operational.expenses) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_expenses(r stock_operational.expenses) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_movement_details(r stock_operational.movement_details) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_movement_details(r stock_operational.movement_details) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_movement_details(r stock_operational.movement_details) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_movements(r stock_operational.movements) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_movements(r stock_operational.movements) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_movements(r stock_operational.movements) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_order_bills(r stock_operational.order_bills) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_order_bills(r stock_operational.order_bills) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_order_bills(r stock_operational.order_bills) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_order_items(r stock_operational.order_items) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_order_items(r stock_operational.order_items) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_order_items(r stock_operational.order_items) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_orders(r stock_operational.orders) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_orders(r stock_operational.orders) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_orders(r stock_operational.orders) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_payroll_settlements(r stock_operational.payroll_settlements) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_payroll_settlements(r stock_operational.payroll_settlements) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_payroll_settlements(r stock_operational.payroll_settlements) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_sales_profit_cost_overrides(r stock_operational.sales_profit_cost_overrides) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_sales_profit_cost_overrides(r stock_operational.sales_profit_cost_overrides) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_sales_profit_cost_overrides(r stock_operational.sales_profit_cost_overrides) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_sales_receipt_items(r stock_operational.sales_receipt_items) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_sales_receipt_items(r stock_operational.sales_receipt_items) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_sales_receipt_items(r stock_operational.sales_receipt_items) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_sales_receipt_syncs(r stock_operational.sales_receipt_syncs) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_sales_receipt_syncs(r stock_operational.sales_receipt_syncs) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_sales_receipt_syncs(r stock_operational.sales_receipt_syncs) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_sales_receipts(r stock_operational.sales_receipts) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_sales_receipts(r stock_operational.sales_receipts) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_sales_receipts(r stock_operational.sales_receipts) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_shipment_orders(r stock_operational.shipment_orders) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_shipment_orders(r stock_operational.shipment_orders) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_shipment_orders(r stock_operational.shipment_orders) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_shipments(r stock_operational.shipments) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_shipments(r stock_operational.shipments) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_shipments(r stock_operational.shipments) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_shops(r stock_operational.shops) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_shops(r stock_operational.shops) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_shops(r stock_operational.shops) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_stock_adjustments(r stock_operational.stock_adjustments) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_stock_adjustments(r stock_operational.stock_adjustments) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_stock_adjustments(r stock_operational.stock_adjustments) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_stock_counts(r stock_operational.stock_counts) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_stock_counts(r stock_operational.stock_counts) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_stock_counts(r stock_operational.stock_counts) TO pg_read_all_data;

REVOKE ALL ON FUNCTION stock_operational.typed_project_user_state(r stock_operational.user_state) FROM PUBLIC;
GRANT ALL ON FUNCTION stock_operational.typed_project_user_state(r stock_operational.user_state) TO stock_runtime;
GRANT ALL ON FUNCTION stock_operational.typed_project_user_state(r stock_operational.user_state) TO pg_read_all_data;

GRANT SELECT ON TABLE stock_configuration.loyverse_accounts TO stock_runtime;
GRANT SELECT ON TABLE stock_configuration.loyverse_accounts TO stock_prod_backup;

GRANT SELECT(id) ON TABLE stock_configuration.loyverse_accounts TO stock_prod_reader;

GRANT SELECT("shopName") ON TABLE stock_configuration.loyverse_accounts TO stock_prod_reader;

GRANT SELECT("storeId") ON TABLE stock_configuration.loyverse_accounts TO stock_prod_reader;

GRANT SELECT(active) ON TABLE stock_configuration.loyverse_accounts TO stock_prod_reader;

GRANT SELECT("sortOrder") ON TABLE stock_configuration.loyverse_accounts TO stock_prod_reader;

GRANT SELECT("createdAt") ON TABLE stock_configuration.loyverse_accounts TO stock_prod_reader;

GRANT SELECT("updatedAt") ON TABLE stock_configuration.loyverse_accounts TO stock_prod_reader;

GRANT SELECT ON TABLE stock_migration.employee_advances TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.employee_compensations TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.employee_timesheets TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.employees TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.expense_categories TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.expenses TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.import_batches TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.movement_details TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.movements TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.order_bills TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.order_items TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.orders TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.payroll_settlements TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.sales_profit_cost_overrides TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.sales_receipt_items TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.sales_receipt_payments TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.sales_receipt_syncs TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.sales_receipts TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.shipment_orders TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.shipments TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.shops TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.stock_adjustments TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.stock_counts TO stock_prod_backup;

GRANT SELECT ON TABLE stock_migration.user_state TO stock_prod_backup;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.commands TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.commands TO stock_prod_backup;

GRANT SELECT ON TABLE stock_operational.environment TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.environment TO stock_prod_backup;

GRANT SELECT ON TABLE stock_operational.media TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.media TO stock_prod_backup;

GRANT INSERT(id) ON TABLE stock_operational.media TO stock_runtime;

GRANT INSERT(provider) ON TABLE stock_operational.media TO stock_runtime;

GRANT INSERT("providerFileId") ON TABLE stock_operational.media TO stock_runtime;

GRANT INSERT("sourceUrl") ON TABLE stock_operational.media TO stock_runtime;

GRANT INSERT("fileName"),UPDATE("fileName") ON TABLE stock_operational.media TO stock_runtime;

GRANT INSERT("mimeType"),UPDATE("mimeType") ON TABLE stock_operational.media TO stock_runtime;

GRANT INSERT("sizeBytes"),UPDATE("sizeBytes") ON TABLE stock_operational.media TO stock_runtime;

GRANT INSERT("createdBy"),UPDATE("createdBy") ON TABLE stock_operational.media TO stock_runtime;

GRANT SELECT ON TABLE stock_operational.movement_location_settings TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.movement_location_settings TO stock_prod_reader;
GRANT SELECT ON TABLE stock_operational.movement_location_settings TO stock_prod_backup;

GRANT USAGE ON SEQUENCE stock_operational.order_bills_id_seq TO stock_runtime;
GRANT SELECT ON SEQUENCE stock_operational.order_bills_id_seq TO stock_prod_backup;

GRANT USAGE ON SEQUENCE stock_operational.order_items_id_seq TO stock_runtime;
GRANT SELECT ON SEQUENCE stock_operational.order_items_id_seq TO stock_prod_backup;

GRANT SELECT ON TABLE stock_operational.products TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.products TO stock_prod_reader;
GRANT SELECT ON TABLE stock_operational.products TO stock_prod_backup;

GRANT INSERT("productCode"),UPDATE("productCode") ON TABLE stock_operational.products TO stock_runtime;

GRANT INSERT("productName"),UPDATE("productName") ON TABLE stock_operational.products TO stock_runtime;

GRANT INSERT(variant),UPDATE(variant) ON TABLE stock_operational.products TO stock_runtime;

GRANT INSERT("referenceImageMediaId"),UPDATE("referenceImageMediaId") ON TABLE stock_operational.products TO stock_runtime;

GRANT UPDATE("updatedAt") ON TABLE stock_operational.products TO stock_runtime;

GRANT UPDATE("deletedAt") ON TABLE stock_operational.products TO stock_runtime;

GRANT INSERT("createdBy") ON TABLE stock_operational.products TO stock_runtime;

GRANT USAGE ON SEQUENCE stock_operational.products_id_seq TO stock_runtime;
GRANT SELECT ON SEQUENCE stock_operational.products_id_seq TO stock_prod_backup;

GRANT SELECT ON TABLE stock_operational.revision TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.revision TO stock_prod_backup;

GRANT UPDATE(value) ON TABLE stock_operational.revision TO stock_runtime;

GRANT SELECT,INSERT,UPDATE ON TABLE stock_operational.side_effects TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.side_effects TO stock_prod_backup;

GRANT SELECT ON TABLE stock_operational.stock_locations TO stock_runtime;
GRANT SELECT ON TABLE stock_operational.stock_locations TO stock_prod_reader;
GRANT SELECT ON TABLE stock_operational.stock_locations TO stock_prod_backup;

GRANT INSERT(name) ON TABLE stock_operational.stock_locations TO stock_runtime;

GRANT INSERT(type) ON TABLE stock_operational.stock_locations TO stock_runtime;

GRANT INSERT("shopId") ON TABLE stock_operational.stock_locations TO stock_runtime;

GRANT UPDATE("deletedAt") ON TABLE stock_operational.stock_locations TO stock_runtime;

GRANT USAGE ON SEQUENCE stock_operational.stock_locations_id_seq TO stock_runtime;
GRANT SELECT ON SEQUENCE stock_operational.stock_locations_id_seq TO stock_prod_backup;

GRANT USAGE ON SEQUENCE stock_operational.user_state_id_seq TO stock_runtime;
GRANT SELECT ON SEQUENCE stock_operational.user_state_id_seq TO stock_prod_backup;

-- PostgreSQL database dump complete
