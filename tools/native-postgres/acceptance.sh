# Sourced after the pinned predecessor has independently proved the final schema.
# Older table-layout campaigns keep their original source and assertions.
type_history=$(mktemp -d "$PWD/pre-location-type-source.XXXXXX")
python3 "$STOCK_NATIVE_ROOT/tools/location-type/history-copy.py" "$type_history"
location_history=$(mktemp -d "$PWD/pre-location-source.XXXXXX")
python3 "$STOCK_NATIVE_ROOT/tools/movement-locations/history-copy.py" "$location_history"
receipt_history=$(mktemp -d "$PWD/pr98-payment-source.XXXXXX")
python3 "$STOCK_NATIVE_ROOT/tools/native-postgres/receipt-payment-history-copy.py" "$receipt_history"
install_receipt_jsonb(){
 local database=$1
 {
  printf "SELECT set_config('stock.allow_receipt_payment_rebuild','reviewed-receipt-payments-jsonb-v1',false);\n"
  printf "SELECT set_config('stock.payment_restore_verified','business-and-config-v1',false);\n"
  printf "SELECT set_config('stock.payment_source',repeat('1',40),false);\n"
  printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false),set_config('stock.expected_purpose',purpose,false) FROM stock_operational.environment;\n"
  printf "SELECT set_config('stock.payment_revision',value::text,false) FROM stock_operational.revision;\n"
  printf "SELECT set_config('stock.payment_fingerprint', ("
  sed '$s/;[[:space:]]*$//' "$STOCK_NATIVE_ROOT/tools/migration/single-receipt-payment-fingerprint.sql"
  printf "),false);\n"
  cat "$STOCK_NATIVE_ROOT/tools/migration/operator/20261121063257_receipt_payments_jsonb.sql"
 } | pg psql -U postgres -d "$database" -v ON_ERROR_STOP=1 > "$artifacts/native-jsonb-$database.log"
}
for database in np_application np_records np_media np_browser; do
  pg createdb -U postgres -T sd_base "$database"
  sd_sql "$database" retirement | pg psql -U postgres -d "$database" -v ON_ERROR_STOP=1 > "$artifacts/native-install-$database.log"
  # Prove the actual application does not depend on array input/project helpers.
  pg psql -U postgres -d "$database" -v ON_ERROR_STOP=1 > "$artifacts/native-revoke-$database.log" <<'SQL'
DO $$DECLARE f record; BEGIN FOR f IN SELECT oid::regprocedure sig FROM pg_proc WHERE pronamespace='stock_operational'::regnamespace AND (proname LIKE 'typed_input_%' OR proname LIKE 'typed_project_%') LOOP EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM stock_runtime',f.sig); END LOOP; END$$;
SQL
done
install_movement_shop_schema(){
 local database=$1
 local present
 present=$(pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 -c "SELECT EXISTS(SELECT FROM pg_attribute WHERE attrelid='stock_operational.movement_details'::regclass AND attname='shopId' AND NOT attisdropped)")
 if [[ "$present" == f ]]; then
  {
   printf "SELECT set_config('stock.movement_shop_install','reviewed-movement-shop-ids-v1',false);\n"
   printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false),set_config('stock.expected_purpose',purpose,false) FROM stock_operational.environment;\n"
   printf "SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision;\n"
   cat "$STOCK_NATIVE_ROOT/supabase/migrations/20261122125311_movement_shop_ids.sql"
  } | pg psql -U postgres -d "$database" -v ON_ERROR_STOP=1 > "$artifacts/movement-shop-install-$database.log"
 fi
}
native_run(){
 local database=$1; shift
 local source_override="${STOCK_NATIVE_SOURCE_OVERRIDE:-}"
 if [[ -z "$source_override" && "${STOCK_CURRENT_LOCATION_TYPE:-}" != 1 ]]; then
  if [[ "${STOCK_CURRENT_MOVEMENT_LOCATIONS:-}" == 1 ]]; then source_override="$type_history"; else source_override="$location_history"; fi
 fi
 if [[ -z "${STOCK_NATIVE_SOURCE_OVERRIDE:-}" ]]; then install_movement_shop_schema "$database"; fi
 local target; target=$(identity "$database")
 (cd "${source_override:-$STOCK_NATIVE_ROOT}" && env -i PATH="$PATH" NODE_PATH="${NODE_PATH:-}" STOCK_CHROMIUM_EXECUTABLE="${STOCK_CHROMIUM_EXECUTABLE:-/usr/bin/google-chrome}" STOCK_TARGET_ISOLATION_ID="$target" STOCK_STORAGE=supabase STOCK_STAGING_ENABLED=true STOCK_ALLOW_LOCAL_TEST_DATABASE=true STOCK_DATABASE_URL="postgres://stock_test:synthetic-only@127.0.0.1:$port/$database" STOCK_STAGING_AUTH_TOKEN=synthetic-authorization-token-32-characters node --test "$@")
}
native_run np_records tools/native-postgres/records.test.cjs
install_receipt_jsonb np_application
native_run np_application tools/native-postgres/application.test.cjs
native_run np_media tools/native-postgres/media-line.test.cjs
native_run np_browser tools/native-postgres/browser.test.cjs
pg createdb -U postgres -T sd_base np_bill
sd_sql np_bill retirement | pg psql -U postgres -d np_bill -v ON_ERROR_STOP=1 > "$artifacts/native-install-np_bill.log"
native_run np_bill tools/native-postgres/bill-identity.test.cjs
native_run np_bill --test-name-pattern="actual LINE order-image" tools/native-postgres/media-line.test.cjs
# Identity sequence high-water state (including rolled-back gaps) is recovery
# data. Exercise pg_dump/restore, not just a MAX(id) reconstruction.
pg psql -U postgres -d np_bill -v ON_ERROR_STOP=1 -c "SELECT nextval('stock_operational.order_bills_id_seq');" > "$artifacts/bill-identity-unused-reservation.log"
pg pg_dump -U postgres -d np_bill --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/bill-identity-recovery.sql"
pg createdb -U postgres np_bill_restore
pg psql -U postgres -d np_bill_restore -v ON_ERROR_STOP=1 < "$artifacts/bill-identity-recovery.sql" > "$artifacts/bill-identity-restore.log"
for database in np_bill np_bill_restore; do
 pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 > "$artifacts/bill-identity-$database.txt" <<'SQL'
SELECT id::text,revision::text,to_jsonb(t)::text FROM stock_operational.order_bills t ORDER BY id;
SELECT last_value,is_called FROM stock_operational.order_bills_id_seq;
SELECT pg_get_serial_sequence('stock_operational.order_bills','id'),stock_operational.lexeme_mapping_contract_v1();
SELECT relacl::text FROM pg_class WHERE oid='stock_operational.order_bills_id_seq'::regclass;
SELECT to_jsonb(t)::text FROM stock_configuration.loyverse_accounts t ORDER BY id;
SQL
done
cmp "$artifacts/bill-identity-np_bill.txt" "$artifacts/bill-identity-np_bill_restore.txt"
echo 'PASS: order-bill identity app, guarded conversion/inverse and sequence recovery'
echo 'PASS: exact pre-location owners on earlier schema layouts; current standalone location owners run below'

# Separate fresh clone: released order-bill identity plus proposed user-state identity.
pg createdb -U postgres -T sd_base np_sessions
sd_sql np_sessions retirement | pg psql -U postgres -d np_sessions -v ON_ERROR_STOP=1 > "$artifacts/native-install-np_sessions.log"
native_run np_sessions tools/native-postgres/user-state-identity.test.cjs
native_run np_sessions tools/native-postgres/media-line.test.cjs
# Preserve sequence gaps and narrow grants in an actual logical restore.
pg psql -U postgres -d np_sessions -v ON_ERROR_STOP=1 -c "SELECT nextval('stock_operational.user_state_id_seq');" > "$artifacts/session-identity-unused-reservation.log"
pg pg_dump -U postgres -d np_sessions --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/session-identity-recovery.sql"
pg createdb -U postgres np_sessions_restore
pg psql -U postgres -d np_sessions_restore -v ON_ERROR_STOP=1 < "$artifacts/session-identity-recovery.sql" > "$artifacts/session-identity-restore.log"
for database in np_sessions np_sessions_restore; do
 pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 > "$artifacts/session-identity-$database.txt" <<'SQL'
SELECT to_jsonb(t)::text FROM stock_operational.user_state t ORDER BY id;
SELECT last_value,is_called FROM stock_operational.user_state_id_seq;
SELECT pg_get_serial_sequence('stock_operational.user_state','id'),stock_operational.lexeme_mapping_contract_v1();
SELECT relacl::text FROM pg_class WHERE oid='stock_operational.user_state_id_seq'::regclass;
SELECT last_value,is_called FROM stock_operational.order_bills_id_seq;
SELECT to_jsonb(t)::text FROM stock_configuration.loyverse_accounts t ORDER BY id;
SQL
done
cmp "$artifacts/session-identity-np_sessions.txt" "$artifacts/session-identity-np_sessions_restore.txt"
echo 'PASS: user-state identity, actual LINE order/movement image redelivery and sequence recovery'

# Coupled item/reference conversion, after both earlier identity releases.
pg createdb -U postgres -T sd_base np_items
sd_sql np_items retirement | pg psql -U postgres -d np_items -v ON_ERROR_STOP=1 > "$artifacts/native-install-np_items.log"
# Preserve PR93's unchanged relationship tests on its hash-pinned source only.
pr93_source=$(mktemp -d "$PWD/pr93-identity-source.XXXXXX")
python3 "$STOCK_NATIVE_ROOT/tools/native-postgres/reference-history-copy.py" "$pr93_source"
STOCK_NATIVE_SOURCE_OVERRIDE="$pr93_source" native_run np_items tools/native-postgres/item-identity.test.cjs
rm -rf "$pr93_source"
native_run np_items tools/native-postgres/media-line.test.cjs
pg psql -U postgres -d np_items -v ON_ERROR_STOP=1 -c "SELECT nextval('stock_operational.order_items_id_seq');" > "$artifacts/item-identity-unused-reservation.log"
pg pg_dump -U postgres -d np_items --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/item-identity-recovery.sql"
pg createdb -U postgres np_items_restore
pg psql -U postgres -d np_items_restore -v ON_ERROR_STOP=1 < "$artifacts/item-identity-recovery.sql" > "$artifacts/item-identity-restore.log"
for database in np_items np_items_restore; do
 pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 > "$artifacts/item-identity-$database.txt" <<'SQL'
SELECT to_jsonb(t)::text FROM stock_operational.order_items t ORDER BY id;
SELECT to_jsonb(t)::text FROM stock_operational.movement_details t ORDER BY id;
SELECT last_value,is_called FROM stock_operational.order_items_id_seq;
SELECT last_value,is_called FROM stock_operational.order_bills_id_seq;
SELECT last_value,is_called FROM stock_operational.user_state_id_seq;
SELECT pg_get_constraintdef(oid),convalidated,condeferrable,condeferred FROM pg_constraint WHERE conrelid='stock_operational.movement_details'::regclass AND conname='movement_details_purchaseDetailId_fkey';
SELECT relacl::text FROM pg_class WHERE oid='stock_operational.order_items_id_seq'::regclass;
SELECT stock_operational.lexeme_mapping_contract_v1();
SQL
done
cmp "$artifacts/item-identity-np_items.txt" "$artifacts/item-identity-np_items_restore.txt"
echo 'PASS: coupled item/reference identity, unchanged app/LINE flows, FK and all three sequence states restored'

# Actual current source on a separate fresh copy; no historical source overlay.
pg createdb -U postgres -T sd_base np_reference
sd_sql np_reference retirement | pg psql -U postgres -d np_reference -v ON_ERROR_STOP=1 > "$artifacts/native-install-np_reference.log"
native_run np_reference tools/native-postgres/movement-reference-retirement.test.cjs
native_run np_reference tools/native-postgres/media-line.test.cjs
native_run np_reference tools/native-postgres/order-image-uploads.test.cjs
native_run np_reference tools/native-postgres/row-edits.test.cjs
pg psql -U postgres -d np_reference -v ON_ERROR_STOP=1 -c "SELECT nextval('stock_operational.order_items_id_seq');" > "$artifacts/retired-reference-unused-reservation.log"
pg pg_dump -U postgres -d np_reference --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/retired-reference-recovery.sql"
pg createdb -U postgres np_reference_restore
pg psql -U postgres -d np_reference_restore -v ON_ERROR_STOP=1 < "$artifacts/retired-reference-recovery.sql" > "$artifacts/retired-reference-restore.log"
for database in np_reference np_reference_restore; do
 pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 > "$artifacts/retired-reference-$database.txt" <<'SQL'
SELECT to_jsonb(t)::text FROM stock_operational.movement_details t ORDER BY id;
SELECT last_value,is_called FROM stock_operational.order_items_id_seq;
SELECT last_value,is_called FROM stock_operational.order_bills_id_seq;
SELECT last_value,is_called FROM stock_operational.user_state_id_seq;
SELECT relname,relacl::text FROM pg_class WHERE relnamespace='stock_operational'::regnamespace AND relkind='S' ORDER BY relname;
SELECT stock_operational.lexeme_mapping_contract_v1();
SELECT count(*) FROM pg_attribute WHERE attrelid='stock_operational.movement_details'::regclass AND attname='purchaseDetailId' AND NOT attisdropped;
SQL
done
cmp "$artifacts/retired-reference-np_reference.txt" "$artifacts/retired-reference-np_reference_restore.txt"
echo 'PASS: unused reference removed, unchanged actual app/LINE owners, logical inverse and all three sequence states restored'

# Lean-sync acceptance owns a fresh empty final-schema copy. Never assume the
# earlier shared reference/LINE campaigns or their historical seeds were empty.
pg createdb -U postgres -T np_reference np_lean_sales
pg psql -U postgres -d np_lean_sales -v ON_ERROR_STOP=1 > "$artifacts/lean-sales-empty-copy.log" <<'SQL'
DO $$DECLARE names text;BEGIN
 SELECT string_agg(format('%I.%I',schemaname,tablename),',') INTO names
 FROM pg_tables WHERE schemaname='stock_operational' AND tablename NOT IN ('environment','revision');
 EXECUTE 'TRUNCATE TABLE '||names||' RESTART IDENTITY CASCADE';
END$$;
SQL
STOCK_NATIVE_SOURCE_OVERRIDE="$receipt_history" native_run np_lean_sales tools/native-postgres/lean-sales.test.cjs
echo 'PASS: lean Loyverse fields, exact reports, late rollback and retained historical details on an empty synthetic copy'

# Separate fresh copy for the proposed JSONB payment rebuild and inverse.
# Existing production data is never a test fixture.
pg createdb -U postgres -T np_reference np_single_payment
pg psql -U postgres -d np_single_payment -v ON_ERROR_STOP=1 > "$artifacts/single-payment-empty-copy.log" <<'SQL'
DO $$DECLARE names text;BEGIN
 SELECT string_agg(format('%I.%I',schemaname,tablename),',') INTO names
 FROM pg_tables WHERE schemaname='stock_operational' AND tablename NOT IN ('environment','revision');
 EXECUTE 'TRUNCATE TABLE '||names||' RESTART IDENTITY CASCADE';
END$$;
SQL
STOCK_NATIVE_SOURCE_OVERRIDE="$receipt_history" native_run np_single_payment tools/native-postgres/receipt-payments-jsonb.test.cjs
pg pg_dump -U postgres -d np_single_payment --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/single-payment-recovery.sql"
pg createdb -U postgres np_single_payment_restore
pg psql -U postgres -d np_single_payment_restore -v ON_ERROR_STOP=1 < "$artifacts/single-payment-recovery.sql" > "$artifacts/single-payment-restore.log"
for database in np_single_payment np_single_payment_restore; do
 pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 > "$artifacts/single-payment-$database.txt" <<'SQL'
SELECT to_jsonb(t)::text FROM stock_operational.sales_receipts t ORDER BY id COLLATE "C";
SELECT to_jsonb(t)::text FROM stock_operational.sales_receipt_items t ORDER BY id COLLATE "C";
SELECT to_jsonb(t)::text FROM stock_operational.sales_receipt_payments t ORDER BY id COLLATE "C";
SELECT to_jsonb(t)::text FROM stock_operational.sales_receipt_syncs t ORDER BY id COLLATE "C";
SELECT last_value,is_called FROM stock_operational.order_bills_id_seq;
SELECT last_value,is_called FROM stock_operational.order_items_id_seq;
SELECT last_value,is_called FROM stock_operational.user_state_id_seq;
SELECT stock_operational.receipt_payment_storage_v1(),has_any_column_privilege('stock_runtime','stock_operational.sales_receipt_payments','INSERT');
SELECT has_function_privilege('anon','stock_operational.receipt_payment_storage_v1()','EXECUTE'),has_function_privilege('authenticated','stock_operational.receipt_payment_storage_v1()','EXECUTE');
SQL
done
cmp "$artifacts/single-payment-np_single_payment.txt" "$artifacts/single-payment-np_single_payment_restore.txt"
echo 'PASS: receipt JSONB payment rebuild/inverse, exact reports, legacy write fence, split preservation and independent logical restore'

# Actual current owners, not the historical copy: table present then physically absent.
pg createdb -U postgres -T np_single_payment np_payments_retired
native_run np_payments_retired tools/native-postgres/receipt-payment-retirement.test.cjs
# Every retained archive/business row and all 15 security/schema metadata sections
# are compared after a real logical dump/restore of the table-absent layout.
python3 "$STOCK_NATIVE_ROOT/tools/native-postgres/receipt-payment-recovery-sql.py" > "$artifacts/payment-retired-fingerprint.sql"
pg pg_dump -U postgres -d np_payments_retired --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/payment-retired-recovery.sql"
pg createdb -U postgres np_payments_retired_restore
pg psql -U postgres -d np_payments_retired_restore -v ON_ERROR_STOP=1 < "$artifacts/payment-retired-recovery.sql" > "$artifacts/payment-retired-restore.log"
for database in np_payments_retired np_payments_retired_restore; do
 pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 < "$artifacts/payment-retired-fingerprint.sql" > "$artifacts/payment-retired-$database.txt"
done
cmp "$artifacts/payment-retired-np_payments_retired.txt" "$artifacts/payment-retired-np_payments_retired_restore.txt"
native_run np_payments_retired_restore tools/native-postgres/receipt-payment-retirement-restored.test.cjs
rm -rf "$receipt_history"
echo 'PASS: current sync/reports/replay/rollback without operational payments; archive and complete recovery preserved'

# Product UAT runs only on a new disposable final-schema copy; never the archive.
pg createdb -U postgres -T np_payments_retired np_product_uat
pg psql -U postgres -d np_product_uat -v ON_ERROR_STOP=1 > "$artifacts/product-uat-empty.log" <<'SQL'
DO $$DECLARE names text;BEGIN SELECT string_agg(format('%I.%I',schemaname,tablename),',') INTO names FROM pg_tables WHERE schemaname='stock_operational' AND tablename NOT IN ('environment','revision');EXECUTE 'TRUNCATE TABLE '||names||' RESTART IDENTITY CASCADE';END$$;
SQL
{
 printf "SELECT set_config('stock.product_master_uat','reviewed-product-master-uat-v1',false);\n"
 printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false) FROM stock_operational.environment;\n"
 cat "$STOCK_NATIVE_ROOT/supabase/migrations/20261122050700_product_master_order_item_uat.sql"
} | pg psql -U postgres -d np_product_uat -v ON_ERROR_STOP=1 > "$artifacts/product-uat-install.log"
pg psql -U postgres -d np_product_uat -v ON_ERROR_STOP=1 < "$STOCK_NATIVE_ROOT/supabase/migrations/20261215182324_product_movement_ai_exclusion.sql" > "$artifacts/product-ai-exclusion-install.log"
native_run np_product_uat tools/product-uat/postgres.test.cjs

# Production-specific SQL is exercised on another owned synthetic localhost copy.
# The real production identity exists only inside that disposable clone.
pg createdb -U postgres -T np_payments_retired np_product_release
native_run np_product_release tools/product-uat/production-release.test.cjs

# Product rows, archived records and the fourth identity sequence are recovery data.
pg pg_dump -U postgres -d np_product_uat --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/product-master-recovery.sql"
pg createdb -U postgres np_product_restore
pg psql -U postgres -d np_product_restore -v ON_ERROR_STOP=1 < "$artifacts/product-master-recovery.sql" > "$artifacts/product-master-restore.log"
for database in np_product_uat np_product_restore; do
 {
  printf 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n'
  printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false) FROM stock_operational.environment;\n"
  cat "$STOCK_NATIVE_ROOT/tools/product-uat/recovery-fingerprint.sql"
  printf 'COMMIT;\n'
 } | pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 > "$artifacts/product-master-recovery-$database.txt"
done
cmp "$artifacts/product-master-recovery-np_product_uat.txt" "$artifacts/product-master-recovery-np_product_restore.txt"
echo 'PASS: product catalogue rows, archived records and identity sequence independently restored'

# Actual guarded backfill and LINE destination IDs on a separate synthetic copy.
pg createdb -U postgres -T np_product_uat np_movement_shops
native_run np_movement_shops tools/movement-shops/postgres.test.cjs

# Egress acceptance uses a fresh synthetic copy and current source, with full
# predecessor-result comparisons and measured database-result reduction.
pg createdb -U postgres -T np_movement_shops np_scoped_reads
native_run np_scoped_reads tools/native-postgres/scoped-reads.test.cjs

# Current movement-location owners run only on their real installed schema.
# Keep both layouts on independent, clean databases. Each app/LINE suite writes fixtures.
for database in np_location_current np_location_app np_location_line np_location_type_app np_location_type_line; do
 pg createdb -U postgres -T np_payments_retired "$database"
 pg psql -U postgres -d "$database" -v ON_ERROR_STOP=1 <<'SQL'
DO $$DECLARE names text;BEGIN SELECT string_agg(format('%I.%I',schemaname,tablename),',') INTO names FROM pg_tables WHERE schemaname='stock_operational' AND tablename NOT IN ('environment','revision');EXECUTE 'TRUNCATE TABLE '||names||' RESTART IDENTITY CASCADE';END$$;
SQL
 install_movement_shop_schema "$database"
done
for database in np_location_app np_location_line np_location_type_app np_location_type_line; do
 {
  printf "SELECT set_config('stock.movement_locations_install','reviewed-movement-locations-v1',false);\n"
  printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false) FROM stock_operational.environment;\n"
  printf "SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision;\n"
  printf "SELECT set_config('stock.stock_locations_install','reviewed-stock-locations-v1',false);\n"
  cat "$STOCK_NATIVE_ROOT/supabase/migrations/20261129070649_stock_locations_foundation.sql"
  cat "$STOCK_NATIVE_ROOT/supabase/migrations/20261129070651_movement_stock_location_ids.sql"
 } | pg psql -U postgres -d "$database" -v ON_ERROR_STOP=1 > "$artifacts/locations-install-$database.log"
done
STOCK_CURRENT_MOVEMENT_LOCATIONS=1 native_run np_location_current tools/movement-locations/postgres.test.cjs
STOCK_CURRENT_MOVEMENT_LOCATIONS=1 native_run np_location_app tools/native-postgres/application.test.cjs
STOCK_CURRENT_MOVEMENT_LOCATIONS=1 native_run np_location_line tools/native-postgres/media-line.test.cjs
pg pg_dump -U postgres -d np_location_current --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/movement-locations-recovery.sql"
pg createdb -U postgres np_location_restored
pg psql -U postgres -d np_location_restored -v ON_ERROR_STOP=1 < "$artifacts/movement-locations-recovery.sql" > "$artifacts/movement-locations-restore.log"
for database in np_location_current np_location_restored; do
 pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 < "$STOCK_NATIVE_ROOT/tools/movement-locations/recovery-fingerprint.sql" > "$artifacts/locations-$database.txt"
done
cmp "$artifacts/locations-np_location_current.txt" "$artifacts/locations-np_location_restored.txt"
rm -rf "$location_history"
echo 'PASS: CURRENT location IDs, guarded backfill, LINE/web/provider safety and complete recovery'

# Current type/enum layout: prior kind/text campaigns above retain exact source.
pg createdb -U postgres -T np_location_current np_location_type
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_location_type tools/location-type/postgres.test.cjs
for database in np_location_type_app np_location_type_line; do
 {
  printf "SELECT set_config('stock.location_type_install','reviewed-location-type-enum-v1',false);\n"
  printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false) FROM stock_operational.environment;\n"
  printf "SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision;\n"
  cat "$STOCK_NATIVE_ROOT/supabase/migrations/20261129084056_stock_location_type_enum.sql"
 } | pg psql -U postgres -d "$database" -v ON_ERROR_STOP=1 > "$artifacts/type-install-$database.log"
done
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_location_type_app tools/native-postgres/application.test.cjs
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_location_type_line tools/native-postgres/media-line.test.cjs
pg pg_dump -U postgres -d np_location_type --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/location-type-recovery.sql"
pg createdb -U postgres np_location_type_restore
pg psql -U postgres -d np_location_type_restore -v ON_ERROR_STOP=1 < "$artifacts/location-type-recovery.sql" > "$artifacts/location-type-restore.log"
for database in np_location_type np_location_type_restore; do
 pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 < "$STOCK_NATIVE_ROOT/tools/location-type/recovery-fingerprint.sql" > "$artifacts/type-$database.txt"
done
cmp "$artifacts/type-np_location_type.txt" "$artifacts/type-np_location_type_restore.txt"
rm -rf "$type_history"
echo 'PASS: current location type enum, references, runtime/LINE behavior and full recovery'

# Additive receiving schema, current routes and exact retry/concurrency behavior.
pg createdb -U postgres -T np_movement_shops np_order_receiving
{
 printf "SELECT set_config('stock.stock_locations_install','reviewed-stock-locations-v1',false),set_config('stock.movement_locations_install','reviewed-movement-locations-v1',false);\n"
 printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false) FROM stock_operational.environment;\n"
 printf "SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision;\n"
 cat "$STOCK_NATIVE_ROOT/supabase/migrations/20261129070649_stock_locations_foundation.sql"
 cat "$STOCK_NATIVE_ROOT/supabase/migrations/20261129070651_movement_stock_location_ids.sql"
} | pg psql -U postgres -d np_order_receiving -v ON_ERROR_STOP=1 > "$artifacts/receiving-foundation.log"
{
 printf "SELECT set_config('stock.location_type_install','reviewed-location-type-enum-v1',false);\n"
 printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false) FROM stock_operational.environment;\n"
 printf "SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision;\n"
 cat "$STOCK_NATIVE_ROOT/supabase/migrations/20261129084056_stock_location_type_enum.sql"
} | pg psql -U postgres -d np_order_receiving -v ON_ERROR_STOP=1 > "$artifacts/receiving-location-type.log"
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_order_receiving tools/order-receiving/postgres.test.cjs
pg pg_dump -U postgres -d np_order_receiving --schema=stock_operational --schema=stock_migration --schema=stock_configuration > "$artifacts/receiving-recovery.sql"
pg createdb -U postgres np_receiving_restore
pg psql -U postgres -d np_receiving_restore -v ON_ERROR_STOP=1 < "$artifacts/receiving-recovery.sql" > "$artifacts/receiving-restore.log"
for database in np_order_receiving np_receiving_restore; do
 {
  printf 'BEGIN READ ONLY;\n'
  printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,true) FROM stock_operational.environment;\n"
  cat "$STOCK_NATIVE_ROOT/tools/order-receiving/recovery-fingerprint.sql"
  printf 'COMMIT;\n'
 } | pg psql -U postgres -d "$database" -XqAt -v ON_ERROR_STOP=1 > "$artifacts/receiving-$database.txt"
done
cmp "$artifacts/receiving-np_order_receiving.txt" "$artifacts/receiving-np_receiving_restore.txt"
pg createdb -U postgres -T np_receiving_restore np_receiving_app
pg psql -U postgres -d np_receiving_app -v ON_ERROR_STOP=1 <<'SQL'
DO $$DECLARE names text;BEGIN SELECT string_agg(format('%I.%I',schemaname,tablename),',') INTO names FROM pg_tables WHERE schemaname='stock_operational' AND tablename NOT IN ('environment','revision');EXECUTE 'TRUNCATE TABLE '||names||' RESTART IDENTITY CASCADE';END$$;
SQL
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_receiving_app tools/native-postgres/application.test.cjs
pg createdb -U postgres -T np_receiving_restore np_receiving_line
pg psql -U postgres -d np_receiving_line -v ON_ERROR_STOP=1 <<'SQL'
DO $$DECLARE names text;BEGIN SELECT string_agg(format('%I.%I',schemaname,tablename),',') INTO names FROM pg_tables WHERE schemaname='stock_operational' AND tablename NOT IN ('environment','revision');EXECUTE 'TRUNCATE TABLE '||names||' RESTART IDENTITY CASCADE';END$$;
SQL
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_receiving_line tools/native-postgres/media-line.test.cjs

# Extend the same released receipt schema on a separate disposable database.
pg createdb -U postgres -T np_receiving_restore np_stock_transfers
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_stock_transfers tools/stock-transfers/postgres.test.cjs

# Completed work dates use the current attendance API and an independent clone.
pg createdb -U postgres -T np_receiving_restore np_work_logs
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_work_logs tools/work-logs/postgres.test.cjs

# Verify the current Orders filters independently of the pinned scoped-read witness.
pg createdb -U postgres -T np_receiving_restore np_order_delivery_filters
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_order_delivery_filters tools/order-list/postgres-delivery-filter.test.cjs

# Keep the earlier image tests on their pinned source. Exercise the expanded JSON
# creation flow separately with the real current route and fake Drive.
pg createdb -U postgres -T np_receiving_restore np_order_image_batch
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_order_image_batch --test-name-pattern='current order creation commits more than 10 separate uploads per type|current Order Detail durably replays' tools/native-postgres/order-image-uploads.test.cjs

# Verify the browser route on a disposable released schema with mocked Drive.
pg createdb -U postgres -T np_receiving_restore np_web_movement_item
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_web_movement_item tools/stock-transfers/web-item-postgres.test.cjs

# Read-only AI route on the current catalogue and transfer schema with a fake bridge.
pg createdb -U postgres -T np_receiving_restore np_movement_ai
STOCK_CURRENT_LOCATION_TYPE=1 native_run np_movement_ai tools/movement-ai/postgres.test.cjs
