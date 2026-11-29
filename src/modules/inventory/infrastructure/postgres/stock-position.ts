import 'server-only';
import {currentTransaction} from '@/infrastructure/persistence/postgres/database';

// Existing installations and historical fixtures can still run receiving.
export async function transfersInstalled(): Promise<boolean> {
  const {rows} = await currentTransaction().query<{installed:boolean}>(
    "SELECT to_regclass('stock_operational.stock_transfer_postings') IS NOT NULL AS installed",
  );
  return rows[0]?.installed === true;
}

// A receipt contributes one signed entry and a transfer contributes both legs.
// Reversals are already stored from the original destination back to its source.
export async function positions(productIds: string[]) {
  const {rows} = await currentTransaction().query<{productId:string; locationId:string; locationName:string; quantity:string}>(`
    WITH deltas AS (
      SELECT "productId","locationId",delta FROM stock_operational.order_stock_entries WHERE "productId"=ANY($1::bigint[])
      UNION ALL
      SELECT p."productId",leg.location,leg.delta FROM stock_operational.stock_transfer_postings p
      CROSS JOIN LATERAL (VALUES (p."fromLocationId",-p.quantity),(p."toLocationId",p.quantity)) leg(location,delta)
      WHERE p."productId"=ANY($1::bigint[])
    )
    SELECT d."productId"::text,d."locationId"::text,l.name AS "locationName",sum(d.delta)::text AS quantity
    FROM deltas d JOIN stock_operational.stock_locations l ON l.id=d."locationId"
    GROUP BY d."productId",d."locationId",l.name ORDER BY l.name,d."locationId"
  `, [productIds]);
  return rows;
}
