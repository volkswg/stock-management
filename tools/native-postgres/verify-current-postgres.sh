#!/usr/bin/env bash
# Required CI. Only owned, synthetic databases in a new local Docker container.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
host=${DOCKER_HOST:-unix:///var/run/docker.sock}
case "$host" in unix://*) ;; *) echo 'A local Unix Docker socket is required' >&2; exit 1;; esac
test -S "${host#unix://}"
fixtures=tools/native-postgres/fixtures
work=$(mktemp -d)
container=''
cleanup(){ if test -n "$container"; then docker --host="$host" rm -fv "$container" >/dev/null; fi; rm -rf "$work"; }
trap cleanup EXIT
mkdir "$work/docker-client"
printf '{"auths":{}}\n' > "$work/docker-client/config.json"
export DOCKER_CONFIG="$work/docker-client"
python3 tools/native-postgres/pending-migrations.py > "$work/pending"
container=$(docker --host="$host" run -d --memory=1g --cpus=2 -p 127.0.0.1::5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17.7)
pg(){ docker --host="$host" exec -i "$container" "$@"; }
for attempt in {1..60}; do
 if pg pg_isready -h 127.0.0.1 -U postgres </dev/null >/dev/null 2>&1; then break; fi
 sleep 1
done
port=$(docker --host="$host" port "$container" 5432/tcp | sed -n 's/^127\.0\.0\.1:\([0-9]*\)$/\1/p')
[[ "$port" =~ ^[0-9]+$ ]]
sql(){ local db=$1; shift; pg psql -Xq -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
clone(){ pg createdb -U postgres -T "$1" "$2" </dev/null; }
guard(){
 printf "SELECT set_config('stock.expected_isolation_id',isolation_id::text,false) FROM stock_operational.environment WHERE singleton AND purpose='isolated-staging';\n"
 printf "SELECT set_config('stock.expected_revision',value::text,false) FROM stock_operational.revision WHERE singleton;\n"
}
schema(){
 pg pg_dump -U postgres --schema-only --no-owner --no-comments -n stock_operational -n stock_migration -n stock_configuration -d "$1" </dev/null |
   sed -E '/^\\(un)?restrict[[:space:]]/d' |
   # PostgreSQL can flatten this positive OR chain when restoring the trigger.
   # Do not normalize other predicates, trigger clauses, functions or ACLs.
   sed -E '/^CREATE TRIGGER protect_posted_movement_stock .* WHEN .* EXECUTE FUNCTION /{
     s@\(\(\(\(\(\(old\."productId" IS DISTINCT FROM new\."productId"\) OR \(old\.quantity IS DISTINCT FROM new\.quantity\)\) OR \(old\."fromLocationId" IS DISTINCT FROM new\."fromLocationId"\)\) OR \(old\."toLocationId" IS DISTINCT FROM new\."toLocationId"\)\) OR \(old\."deletedAt" IS DISTINCT FROM new\."deletedAt"\)\)\)@(((old."productId" IS DISTINCT FROM new."productId") OR (old.quantity IS DISTINCT FROM new.quantity) OR (old."fromLocationId" IS DISTINCT FROM new."fromLocationId") OR (old."toLocationId" IS DISTINCT FROM new."toLocationId") OR (old."deletedAt" IS DISTINCT FROM new."deletedAt")))@
   }'
}
sql postgres </dev/null -c "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
 CREATE ROLE stock_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
 CREATE ROLE stock_test LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'synthetic-only';
 CREATE ROLE stock_prod_reader NOLOGIN; CREATE ROLE stock_prod_backup NOLOGIN;
 GRANT stock_runtime TO stock_test;"
pg createdb -U postgres ci_pre_receiving </dev/null
sql ci_pre_receiving < "$fixtures/released-schema.sql"
sql ci_pre_receiving < "$fixtures/bootstrap.sql"
clone ci_pre_receiving ci_pre_transfer
{
 guard
 printf "SET stock.receiving_install='reviewed-order-receiving-v1';\n"
 cat supabase/migrations/20261129123325_order_receiving_stock_after_location_type.sql
} | sql ci_pre_transfer >/dev/null
clone ci_pre_transfer ci_released
{
 guard
 printf "SET stock.transfer_install='reviewed-home-to-shop-transfer-v1';\n"
 cat supabase/migrations/20261129153000_home_to_shop_stock_transfers.sql
 printf "SET stock.movement_destination_edit='reviewed-v1';\n"
 cat tools/migration/operator/20261204120000_movement_destination_edit.sql
} | sql ci_released >/dev/null
sql ci_released </dev/null -c "
SELECT 1/(to_regclass('stock_operational.sales_receipt_payments') IS NULL
 AND to_regclass('stock_migration.sales_receipt_payments') IS NOT NULL
 AND to_regclass('stock_operational.stock_transfer_postings') IS NOT NULL
 AND to_regclass('stock_operational.order_stock_entries') IS NOT NULL
 AND has_column_privilege('stock_runtime','stock_operational.movement_details','toLocationId','UPDATE')
 AND NOT has_column_privilege('stock_runtime','stock_operational.movement_details','fromLocationId','UPDATE')
 AND NOT has_table_privilege('anon','stock_configuration.loyverse_accounts','SELECT'))::int;" >/dev/null

clone ci_released ci_candidate
clone ci_released ci_populated
sql ci_populated < "$fixtures/upgrade-seed.sql" >/dev/null
while IFS= read -r file; do
 printf 'Applying pending migration to empty and populated released schemas: %s\n' "$file"
 sql ci_candidate < "$file"
 sql ci_populated < "$file"
done < "$work/pending"
sql ci_populated </dev/null -c "SELECT 1/(EXISTS(SELECT FROM stock_operational.orders WHERE id='CI-UPGRADE-ORDER') AND EXISTS(SELECT FROM stock_operational.order_items WHERE \"orderId\"='CI-UPGRADE-ORDER'))::int;" >/dev/null
echo 'PASS: current PostgreSQL bootstrap and empty/populated upgrade with synthetic SQL; no workbook import.'

# Verify a genuine logical dump/restore of the upgraded, populated target.
# Publish hashes and counts only, not the dump.
pg pg_dump -U postgres -Fc -n stock_operational -n stock_migration -n stock_configuration -d ci_populated </dev/null > "$work/current.dump"
pg createdb -U postgres ci_restore </dev/null
pg pg_restore -U postgres --exit-on-error --single-transaction -d ci_restore < "$work/current.dump"
for db in ci_populated ci_restore; do
 sql "$db" -At < "$fixtures/round-trip.sql" > "$work/$db.jsonl"
 schema "$db" > "$work/$db.schema.sql"
done
cmp "$work/ci_populated.jsonl" "$work/ci_restore.jsonl"
diff -u "$work/ci_populated.schema.sql" "$work/ci_restore.schema.sql"
python3 - "$work" "${STOCK_CI_EVIDENCE_DIR:-}" <<'PY'
import hashlib,json,sys
from pathlib import Path
work=Path(sys.argv[1])
fingerprint=[json.loads(line) for line in (work/'ci_restore.jsonl').read_text().splitlines()]
result={
 'syntheticOnly':True, 'restored':True,
 'tableCount':sum('table' in entry for entry in fingerprint),
 'sequenceCount':sum('sequence' in entry for entry in fingerprint),
 'schemaSha256':hashlib.sha256((work/'ci_restore.schema.sql').read_bytes()).hexdigest(),
 'dataAndIdentitySha256':hashlib.sha256((work/'ci_restore.jsonl').read_bytes()).hexdigest(),
 'testedMigrations':(work/'pending').read_text().splitlines(),
}
assert result['tableCount']>=53 and result['sequenceCount']>=4
if sys.argv[2]:
 Path(sys.argv[2],'current-postgres-recovery.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result,sort_keys=True))
PY

runtime(){
 local db=$1; shift
 local target
 target=$(sql "$db" -At -c "SELECT isolation_id FROM stock_operational.environment WHERE singleton AND purpose='isolated-staging'" </dev/null)
 [[ "$target" =~ ^[0-9a-f-]{36}$ ]]
 env -i PATH="$PATH" NODE_PATH="${NODE_PATH:-}" STOCK_CHROMIUM_EXECUTABLE="${STOCK_CHROMIUM_EXECUTABLE:-/usr/bin/google-chrome}" \
   STOCK_TARGET_ISOLATION_ID="$target" STOCK_STORAGE=supabase STOCK_STAGING_ENABLED=true STOCK_ALLOW_LOCAL_TEST_DATABASE=true \
   STOCK_DATABASE_URL="postgres://stock_test:synthetic-only@127.0.0.1:$port/$db" \
   STOCK_STAGING_AUTH_TOKEN=synthetic-authorization-token-32-characters node --test "$@"
}
suite(){ local from=$1 db=$2; shift 2; clone "$from" "$db"; runtime "$db" "$@"; }
suite ci_candidate np_blank_product_code tools/native-postgres/order-item-product-code.test.cjs
suite ci_candidate np_application tools/native-postgres/application.test.cjs
suite ci_candidate np_line tools/native-postgres/media-line.test.cjs
suite ci_restore np_browser tools/native-postgres/browser.test.cjs
suite ci_candidate np_work_logs tools/work-logs/postgres.test.cjs
suite ci_candidate np_delivery tools/order-list/postgres-delivery-filter.test.cjs
suite ci_candidate np_uploads --test-name-pattern='current order creation commits more than 10 separate uploads per type|current Order Detail durably replays' tools/native-postgres/order-image-uploads.test.cjs
suite ci_pre_receiving np_receiving tools/order-receiving/postgres.test.cjs
clone ci_pre_transfer np_stock_transfers
sql np_stock_transfers </dev/null -c "INSERT INTO stock_operational.stock_locations(name,type) VALUES('CI warehouse','warehouse'); INSERT INTO stock_operational.movement_location_settings(singleton,\"defaultSourceLocationId\") SELECT true,id FROM stock_operational.stock_locations WHERE name='CI warehouse';"
runtime np_stock_transfers tools/stock-transfers/postgres.test.cjs
suite ci_pre_transfer np_web_movement_item tools/stock-transfers/web-item-postgres.test.cjs
suite ci_pre_transfer np_movement_ai tools/movement-ai/postgres.test.cjs
echo 'PASS: current app, LINE, inventory, order uploads and browser retry against synthetic PostgreSQL.'
