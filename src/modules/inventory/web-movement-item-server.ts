import "server-only";
import type { Storage } from "./infrastructure/postgres/storage";
import { appendMovementJourneyItem } from "./server";
import { lockWebMovementItemDestination, resolveWebMovementItemSource, webMovementItemShops } from "./infrastructure/postgres/web-movement-item";
import type { WebMovementItemOptions } from "./web-movement-item-contracts";
export { WebMovementItemRejection } from "./infrastructure/postgres/web-movement-item";

export async function readWebMovementItemOptions(movementId: string): Promise<WebMovementItemOptions> {
  const { source } = await resolveWebMovementItemSource(movementId);
  return { sourceName: source.name, shops: await webMovementItemShops() };
}

export async function addWebMovementItem({ storage, movementId, itemId, shopId, upload }: {
  storage: Pick<Storage, "movementMasters" | "movementDetails">;
  movementId: string;
  itemId: string;
  shopId: string;
  upload: () => Promise<string>;
}) {
  const { masterId, source } = await resolveWebMovementItemSource(movementId, true);
  const destination = await lockWebMovementItemDestination(source.id, shopId);
  const imageUrl = await upload();
  const now = new Date().toISOString();
  await appendMovementJourneyItem(storage, () => ({
    id: itemId, masterId, shopId, shop: destination.name, quantity: "", remark: "",
    fromLocationId: source.id, fromLocation: source.name,
    toLocationId: destination.id, toLocation: destination.locationName,
    imageUrl, status: "created", createdAt: now, updatedAt: now,
    stockCounted: false, isNewArrival: false,
  }));
  // A photo-only item has no quantity yet and does not update the master or post stock.
  return { itemId, shopId };
}
