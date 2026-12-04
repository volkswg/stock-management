import "server-only";
import { currentTransaction, requireMutation } from "@/infrastructure/persistence/postgres/database";
import type { MovementDestinationChange, MovementDestinationOptions } from "../../movement-destination-contracts";

export class MovementDestinationError extends Error {
  constructor(message: string, readonly itemId?: string) { super(message); }
}

async function available(): Promise<boolean> {
  const result = await currentTransaction().query<{ available: boolean }>(`
    SELECT CASE WHEN to_regclass('stock_operational.stock_transfer_postings') IS NOT NULL AND EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid='stock_operational.movement_details'::regclass
        AND attname='toLocationId' AND NOT attisdropped
    ) THEN has_column_privilege(current_user,'stock_operational.movement_details','toLocationId','UPDATE')
    ELSE false END AS available`);
  return result.rows[0]?.available === true;
}

const destination = `FROM stock_operational.stock_locations l
  JOIN stock_operational.shops s ON s.id=l."shopId"
  WHERE l.type='shop' AND l."deletedAt" IS NULL AND s."deletedAt" IS NULL AND s.active`;
const route = `FROM stock_operational.movement_details m
  JOIN stock_operational.movements d ON d.id=m."movementMasterId"
  LEFT JOIN stock_operational.stock_locations f ON f.id=m."fromLocationId"
  WHERE upper(d.id)=$1 AND d."deletedAt" IS NULL AND m."deletedAt" IS NULL`;
const eligible = `coalesce(lower(btrim(d.status)) IN ('created','in_progress')
  AND lower(btrim(m.status))='created' AND m."shopId" IS NOT NULL AND m."toLocationId" IS NOT NULL
  AND f.type='warehouse' AND f."deletedAt" IS NULL AND f."shopId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM stock_operational.stock_transfer_postings p WHERE p."movementItemId"=m.id), false)`;

export async function readMovementDestinationOptions(masterId: string, shopScope?: readonly string[]): Promise<MovementDestinationOptions> {
  if (!await available()) return { available: false, shops: [], items: [] };
  const client = currentTransaction();
  const { rows: shops } = await client.query<{ id: string; name: string }>(
    `SELECT s.id,s.name ${destination} AND ($1::text[] IS NULL OR s.id=ANY($1::text[])) ORDER BY s.name,s.id`, [shopScope ?? null]);
  const { rows: items } = await client.query<{ id: string; shopId: string; revision: string }>(
    `SELECT m.id,m."shopId",m.revision::text ${route} AND ${eligible} ORDER BY m.id`, [masterId.toUpperCase()]);
  return { available: true, shops, items };
}

export async function changeMovementDestination(masterId: string, change: MovementDestinationChange): Promise<void> {
  const client = requireMutation();
  if (!await available()) throw new MovementDestinationError("Changing the destination is not available on this deployment.");
  const items = change.items.map(item => item.id);
  const locked = await client.query<{ id: string; shopId: string; revision: string; eligible: boolean }>(
    `SELECT m.id,m."shopId",m.revision::text,${eligible} AS eligible
      ${route} AND m.id=ANY($2::text[]) ORDER BY m.id FOR UPDATE OF d,m`,
    [masterId.toUpperCase(),items],
  );
  const byId = new Map(locked.rows.map(row => [row.id,row]));
  for (const item of change.items) {
    const current = byId.get(item.id);
    if (!current?.eligible) throw new MovementDestinationError("This item is no longer eligible. It may be delivered, posted, or no longer have a mapped source.", item.id);
    if (current.shopId !== change.sourceShopId || current.revision !== item.revision) {
      throw new MovementDestinationError("This item changed since you selected it. Refresh and review the selection.", item.id);
    }
  }
  const target = await client.query<{ id: string; shopName: string; locationName: string }>(
    `SELECT l.id::text,s.name AS "shopName",l.name AS "locationName"
      ${destination} AND s.id=$1 FOR SHARE OF s,l`, [change.shopId],
  );
  if (target.rowCount !== 1) throw new MovementDestinationError("The new shop is inactive or no longer has an active stock location.");
  const {id,shopName,locationName} = target.rows[0];
  const result = await client.query(`
    UPDATE stock_operational.movement_details
    SET "shopId"=$1,"shopName"=$2,"toLocationId"=$3::bigint,"toLocation"=$4,"updatedAt"=clock_timestamp()
    WHERE id=ANY($5::text[])`, [change.shopId,shopName,id,locationName,items]);
  if (result.rowCount !== items.length) throw new MovementDestinationError("The selected items changed. Refresh and try again.");
}
