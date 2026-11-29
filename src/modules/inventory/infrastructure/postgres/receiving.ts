import 'server-only';
import {positions, transfersInstalled} from './stock-position';
import { currentTransaction, requireMutation, PersistenceFailure } from '@/infrastructure/persistence/postgres/database';
import { trimmedSql } from '@/infrastructure/persistence/postgres/text';
import type { ReceivingStore } from '../../application/ports/receiving';
import type { ReceivingItem, ReceivingLocation, ReceivingEntry, ProductReceiptBalance, ProductReceiptHistory } from '../../receiving-contracts';
import { ReceivingError } from '../../domain/receiving';

async function schema() {
  const { rows } = await currentTransaction().query<{ installed: boolean }>("SELECT to_regclass('stock_operational.order_stock_entries') IS NOT NULL AS installed");
  if (!rows[0]?.installed) throw new PersistenceFailure(503, 'Order receiving stock tracking is not installed on this target.');
}
export class PostgresReceiving implements ReceivingStore {
  async review(orderId: string, lock: boolean) {
    await schema();
    const client = lock ? requireMutation() : currentTransaction();
    const order = await client.query('SELECT id FROM stock_operational.orders WHERE id=$1' + (lock ? ' FOR UPDATE' : ''), [orderId]);
    if (!order.rowCount) return;
    // Explicit receiving projection: historical order snapshots are never rewritten.
    const items = await client.query<Omit<ReceivingItem, 'received'>>(`SELECT i.id::text,i.revision::text,trim_scale(i."deliveredQuantity")::text AS "deliveredQuantity",i."productId"::text AS "productId",coalesce(p."productName",'') AS "productName",coalesce(i."productCode",'') AS "productCode",(i."deletedAt" IS NULL AND o."deletedAt" IS NULL AND ${trimmedSql('o.status')}<>'canceled') AS active,(p.id IS NOT NULL AND p."deletedAt" IS NULL) AS "productActive" FROM stock_operational.order_items i JOIN stock_operational.orders o ON o.id=i."orderId" LEFT JOIN stock_operational.products p ON p.id=i."productId" WHERE i."orderId"=$1 ORDER BY i.id` + (lock ? ' FOR UPDATE OF i' : ''), [orderId]);
    // Lock linked catalogue rows as well so a concurrent archive/link cannot race confirmation.
    if (lock) {
      const products = await client.query<{ id: string; active: boolean }>('SELECT id::text,"deletedAt" IS NULL AS active FROM stock_operational.products WHERE id=ANY($1::bigint[]) ORDER BY id FOR SHARE', [items.rows.flatMap(i => i.productId ? [i.productId] : [])]);
      const active = new Map(products.rows.map(p => [p.id, p.active]));
      for (const item of items.rows) item.productActive = !!item.productId && active.get(item.productId) === true;
    }
    const previous = await client.query<{ itemId: string; productId: string; locationId: string; quantity: string }>(`SELECT DISTINCT ON (e."orderItemId") e."orderItemId"::text AS "itemId",e."productId"::text AS "productId",e."locationId"::text AS "locationId",e.quantity::text FROM stock_operational.order_stock_entries e JOIN stock_operational.order_stock_reconciliations r ON r.id=e."reconciliationId" WHERE r."orderId"=$1 ORDER BY e."orderItemId",e.id DESC`, [orderId]);
    const positions = new Map(previous.rows.map(row => [row.itemId, { productId: row.productId, locationId: row.locationId, quantity: row.quantity }]));
    return items.rows.map(row => ({ ...row, received: positions.get(row.id) ?? null }));
  }
  async locations() {
    await schema();
    return (await currentTransaction().query<ReceivingLocation>(`SELECT l.id::text,l.name,l.type AS kind,l."shopId" FROM stock_operational.stock_locations l LEFT JOIN stock_operational.shops s ON s.id=l."shopId" WHERE l."deletedAt" IS NULL AND (l.type='warehouse' OR (s."deletedAt" IS NULL AND s.active)) ORDER BY l.name,l.id`)).rows;
  }
  async createLocation(name: string, shopId: string | null) {
    await schema();
    const client = requireMutation();
    if (shopId !== null && !(await client.query('SELECT id FROM stock_operational.shops WHERE id=$1 AND active AND "deletedAt" IS NULL FOR SHARE', [shopId])).rowCount) throw new ReceivingError('Choose an active Shop Master record.');
    const duplicate = await client.query('SELECT id FROM stock_operational.stock_locations WHERE lower(name)=lower($1) OR ($2::text IS NOT NULL AND "shopId"=$2)', [name, shopId]);
    if (duplicate.rowCount) throw new ReceivingError('That location name or shop already exists.', 409);
    return (await client.query<ReceivingLocation>('INSERT INTO stock_operational.stock_locations(name,type,"shopId") VALUES($1,$2,$3) RETURNING id::text,name,type AS kind,"shopId"', [name, shopId === null ? 'warehouse' : 'shop', shopId])).rows[0];
  }
  async post(orderId: string, note: string, entries: ReceivingEntry[]) {
    const client = requireMutation();
    // Recheck/lock destinations; reversal into an existing historical location is allowed.
    const ids = [...new Set(entries.map(e => e.locationId))];
    const locations = await client.query<{ id: string; deleted: boolean; shopId: string | null }>('SELECT id::text,"deletedAt" IS NOT NULL AS deleted,"shopId" FROM stock_operational.stock_locations WHERE id=ANY($1::bigint[]) ORDER BY id FOR SHARE', [ids]);
    const shops = await client.query<{ id: string; active: boolean }>('SELECT id,(active AND "deletedAt" IS NULL) AS active FROM stock_operational.shops WHERE id=ANY($1::text[]) ORDER BY id FOR SHARE', [locations.rows.flatMap(l => l.shopId ? [l.shopId] : [])]);
    if (entries.some(e => {
      if (BigInt(e.delta) < BigInt(0)) return false;
      const location = locations.rows.find(l => l.id === e.locationId);
      return !location || location.deleted || (location.shopId !== null && !shops.rows.some(s => s.id === location.shopId && s.active));
    })) throw new ReceivingError('The receiving location changed. Refresh and review before confirming.', 409);
    // Reducing a receipt must not reclaim units already moved out of this location.
    // Transfer postings and receiving corrections use the same writer transaction.
    if (entries.some(e => BigInt(e.delta) < BigInt(0)) && await transfersInstalled()) {
      const changes = new Map<string, bigint>();
      for (const e of entries) {
        const key = e.productId + ':' + e.locationId;
        changes.set(key, (changes.get(key) ?? BigInt(0)) + BigInt(e.delta));
      }
      const stock = new Map((await positions([...new Set(entries.map(e => e.productId))])).map(
        e => [e.productId + ':' + e.locationId, BigInt(e.quantity)],
      ));
      for (const [key, delta] of changes) {
        if (delta < BigInt(0) && (stock.get(key) ?? BigInt(0)) + delta < BigInt(0))
          throw new ReceivingError('Not enough stock remains at this location to reduce this receipt. Reverse the related stock transfer first.', 409);
      }
    }
    const result = await client.query<{ id: string }>('INSERT INTO stock_operational.order_stock_reconciliations("orderId",note) VALUES($1,$2) RETURNING id::text', [orderId, note]);
    for (const e of entries) await client.query('INSERT INTO stock_operational.order_stock_entries("reconciliationId","orderItemId","productId","locationId",previous,quantity,delta) VALUES($1::bigint,$2::bigint,$3::bigint,$4::bigint,$5::bigint,$6::bigint,$7::bigint)', [result.rows[0].id, e.itemId, e.productId, e.locationId, e.previous, e.quantity, e.delta]);
    return { reconciliationId: result.rows[0].id, changedItems: entries.length };
  }
  async balances(productId: string) {
    await schema();
    if (!(await currentTransaction().query('SELECT id FROM stock_operational.products WHERE id=$1::bigint', [productId])).rowCount) throw new ReceivingError('Product was not found.', 404);
    return (await currentTransaction().query<ProductReceiptBalance>(`SELECT e."productId"::text AS "productId",e."locationId"::text AS "locationId",l.name AS "locationName",sum(e.delta)::text AS quantity FROM stock_operational.order_stock_entries e JOIN stock_operational.stock_locations l ON l.id=e."locationId" WHERE e."productId"=$1::bigint GROUP BY e."productId",e."locationId",l.name ORDER BY l.name,e."locationId"`, [productId])).rows;
  }
  async history(productId: string, before?: string) {
    await schema();
    return (await currentTransaction().query<ProductReceiptHistory>(`SELECT e.id::text,e."reconciliationId"::text AS "reconciliationId",r."orderId",e."orderItemId"::text AS "itemId",l.name AS "locationName",e.delta::text,e.quantity::text,r.note,stock_operational.native_timestamp_text(r."createdAt") AS "createdAt" FROM stock_operational.order_stock_entries e JOIN stock_operational.order_stock_reconciliations r ON r.id=e."reconciliationId" JOIN stock_operational.stock_locations l ON l.id=e."locationId" WHERE e."productId"=$1::bigint AND ($2::bigint IS NULL OR e.id<$2::bigint) ORDER BY e.id DESC LIMIT 50`, [productId, before ?? null])).rows;
  }
}
