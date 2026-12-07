import "server-only";
import { currentTransaction, requireMutation } from "@/infrastructure/persistence/postgres/database";
import { lockMovementLocations, readMovementSource } from "./movement-locations";

export class WebMovementItemRejection extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function resolveWebMovementItemSource(id: string, forInsert = false) {
  const client = forInsert ? requireMutation() : currentTransaction();
  const { rows: masters } = await client.query<{ id: string; status: string }>(`
    SELECT id, status FROM stock_operational.movements
    WHERE upper(id)=$1 AND "deletedAt" IS NULL${forInsert ? ' FOR UPDATE' : ''}`, [id.toUpperCase()]);
  if (!masters.length) throw new WebMovementItemRejection(404, "Movement was not found.");
  if (masters.length !== 1 || !["created", "in_progress"].includes(masters[0].status?.trim().toLowerCase())) {
    throw new WebMovementItemRejection(409, "You can only add items to a movement that has not been delivered.");
  }
  const masterId = masters[0].id;
  const { rows } = await client.query<{ id: string | null }>(`
    SELECT DISTINCT "fromLocationId"::text AS id FROM stock_operational.movement_details
    WHERE "movementMasterId"=$1 AND "deletedAt" IS NULL LIMIT 2`, [masterId]);
  if (rows.length > 1 || (rows.length && !rows[0].id)) {
    throw new WebMovementItemRejection(409, "The source location for this movement needs operator review.");
  }
  // An empty LINE-created movement starts at the configured default source.
  const source = await readMovementSource(rows[0]?.id ?? undefined);
  if (!source) throw new WebMovementItemRejection(409, "This movement has no available source warehouse.");
  return { masterId, source };
}

const shopLocations = `FROM stock_operational.stock_locations l
  JOIN stock_operational.shops s ON s.id=l."shopId"
  WHERE l.type='shop' AND l."deletedAt" IS NULL AND s."deletedAt" IS NULL AND s.active`;

export async function webMovementItemShops() {
  return (await currentTransaction().query<{ id: string; name: string }>(
    `SELECT s.id,s.name ${shopLocations} ORDER BY s.name,s.id`)).rows;
}

export async function lockWebMovementItemDestination(sourceId: string, shopId: string) {
  const { rows } = await requireMutation().query<{ id: string; name: string; locationName: string }>(
    `SELECT l.id::text,s.name,l.name AS "locationName" ${shopLocations} AND s.id=$1`, [shopId]);
  if (rows.length !== 1) throw new WebMovementItemRejection(409, "Select an active shop with a stock location.");
  await lockMovementLocations(sourceId, rows[0].id, shopId);
  const active = await requireMutation().query('SELECT id FROM stock_operational.shops WHERE id=$1 AND active FOR SHARE', [shopId]);
  if (active.rowCount !== 1) throw new WebMovementItemRejection(409, "This destination shop is no longer active.");
  return rows[0];
}
