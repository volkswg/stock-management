import "server-only";
import type { NativeRecord, RecordValue } from "@/infrastructure/persistence/postgres/native-records";
import type { MovementJourneyItem, MovementJourneyMaster } from "../../contracts";
import type { MovementJourneyStore, MovementJourneyMasterReference } from "../../application/ports/movement-journeys";
import type { Storage } from "./storage";
import {lockMovementLocations} from './movement-locations';
export function createMovementJourneyAdapter(storage: Pick<Storage, "movementMasters" | "movementDetails">) {
  const originals = new WeakMap<MovementJourneyMasterReference, Parameters<Storage["movementMasters"]["update"]>[0]>();
  const project = (r: NativeRecord): MovementJourneyItem => ({ get id() { return r.id; }, get masterId() { return r.movementMasterId; }, get shop() { return r.shopName; }, get shopId() { return r.shopId; }, get quantity() { return r.quantity; }, get remark() { return r.remark; }, get fromLocationId() {return r.fromLocationId;},get toLocationId() {return r.toLocationId;},get fromLocation() { return r.fromLocation; }, get toLocation() { return r.toLocation; }, get imageUrl() { return r.productImageUrl; }, get status() { return r.status; }, get createdAt() { return r.createdAt; }, get updatedAt() { return r.updatedAt; }, get stockCounted() { return r.stockCounted; }, get isNewArrival() { return r.isNewArrival; } });
  function itemsFor(records: NativeRecord[], readId: () => string | undefined) { return records.filter(r => r.movementMasterId === readId() && r.id).map(project); }
  function master(r: Parameters<Storage["movementMasters"]["update"]>[0]): MovementJourneyMasterReference {
    const reference = { get id() { return r.id; }, get userId() { return r.userId; }, get packingDate() { return r.packingDate; }, get deliveredAt() { return r.deliverDateTime; }, get status() { return r.status; }, get quantity() { return r.totalQuantity; }, get createdAt() { return r.createdAt; }, get updatedAt() { return r.updatedAt; } };
    originals.set(reference, r); return reference;
  }
  const masterRecord = (v: MovementJourneyMaster) => ({ id: v.id as RecordValue, userId: v.userId as RecordValue, packingDate: v.packingDate as RecordValue, deliverDateTime: v.deliveredAt as RecordValue, status: v.status as RecordValue, totalQuantity: v.quantity as RecordValue, createdAt: v.createdAt as RecordValue, updatedAt: v.updatedAt as RecordValue });
  const itemRecord = (v: MovementJourneyItem) => ({ id: v.id as RecordValue, movementMasterId: v.masterId as RecordValue, shopName: v.shop as RecordValue, ...(v.shopId ? { shopId: v.shopId as RecordValue } : {}), quantity: v.quantity as RecordValue, remark: v.remark as RecordValue, fromLocation: v.fromLocation as RecordValue, toLocation: v.toLocation as RecordValue, productImageUrl: v.imageUrl as RecordValue, status: v.status as RecordValue, createdAt: v.createdAt as RecordValue, updatedAt: v.updatedAt as RecordValue, stockCounted: v.stockCounted as RecordValue, isNewArrival: v.isNewArrival as RecordValue });
  const store: MovementJourneyStore = {
    async readCombined(masterId) { const [records, rows] = await Promise.all([storage.movementMasters.select('t.id=$1',[masterId]), storage.movementDetails.select('t."movementMasterId"=$1',[masterId])]); return { findMaster(readId) { const record = records.find(r => r.id === readId()); return record ? master(record) : undefined; }, items: readId => itemsFor(rows, readId) }; },
    async readMasters(userId) { return (await storage.movementMasters.select('t."userId"=$1 AND t.status=$2',[userId,"in_progress"])).map(master); },
    async readItems(masterId) { return itemsFor(await storage.movementDetails.select('t."movementMasterId"=$1',[masterId]), () => masterId); },
    async appendItem(read) {
      const item=read(),from=String(item.fromLocationId||''),to=String(item.toLocationId||''),shop=String(item.shopId||'');
      await lockMovementLocations(from,to,shop);
      await storage.movementDetails.insert({...itemRecord(item),fromLocationId:from,toLocationId:to});
    }, appendMaster: value => storage.movementMasters.insert(masterRecord(value)), updateMaster: (target, value) => storage.movementMasters.update(originals.get(target)!, masterRecord(value)),
  };
  return { store, async itemSnapshot(masterIds: string[]) { const records = await storage.movementDetails.select('t."movementMasterId"=ANY($1::text[])',[masterIds]); return { items: (readId: () => string | undefined) => itemsFor(records, readId) }; } };
}
