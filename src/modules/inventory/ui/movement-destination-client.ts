import { isRecord } from "@/shared/lib/is-record";
import type { ProductMovementRecord } from "../contracts";
import { maxMovementDestinationItems, type MovementDestinationChange, type MovementDestinationOptions } from "../movement-destination-contracts";

const path = (masterId: string) => "/api/movements/" + encodeURIComponent(masterId) + "/destination";
const storageKey = (masterId: string) => "stock-movement-destination:v1:" + encodeURIComponent(masterId);
export type PendingMovementDestination = MovementDestinationChange & { key: string; shopName: string };

export class MovementDestinationRequestError extends Error {
  constructor(message: string, readonly uncertain: boolean, readonly itemId?: string) { super(message); }
}

export function pendingMovementDestination(masterId: string): PendingMovementDestination | null {
  const raw = sessionStorage.getItem(storageKey(masterId));
  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || typeof value.key !== "string" || !/^movement-destination:[a-f0-9-]{36}$/.test(value.key) ||
      typeof value.shopId !== "string" || typeof value.shopName !== "string" || typeof value.sourceShopId !== "string" ||
      !Array.isArray(value.items) || !value.items.length || value.items.length > maxMovementDestinationItems ||
      !value.items.every(item => isRecord(item) && typeof item.id === "string" && typeof item.revision === "string")) {
    throw new Error("A saved destination change needs review before you can start another.");
  }
  return { key: value.key, shopId: value.shopId, shopName: value.shopName, sourceShopId: value.sourceShopId, items: value.items };
}

export function beginMovementDestination(masterId: string, change: MovementDestinationChange, shopName: string): PendingMovementDestination {
  if (pendingMovementDestination(masterId)) throw new Error("Check the previous destination change before starting another.");
  const pending = { ...change, shopName, key: "movement-destination:" + crypto.randomUUID() };
  const value = JSON.stringify(pending);
  sessionStorage.setItem(storageKey(masterId), value);
  if (sessionStorage.getItem(storageKey(masterId)) !== value) throw new Error("Enable session storage before changing the destination.");
  return pending;
}

export async function readMovementDestinations(masterId: string): Promise<MovementDestinationOptions> {
  const response = await fetch(path(masterId), {
    cache: "no-store", headers: { Accept: "application/json", "x-stock-edit-protocol": "row-v1" },
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value?.error || "Could not load destination shops.");
  return value;
}

export async function saveMovementDestination(masterId: string, pending: PendingMovementDestination): Promise<{ records: ProductMovementRecord[]; movedIds: string[]; shopId: string }> {
  let response: Response, value: unknown;
  try {
    response = await fetch(path(masterId), {
      method: "PATCH",
      headers: { Accept: "application/json", "Content-Type": "application/json", "Idempotency-Key": pending.key, "x-stock-edit-protocol": "row-v1" },
      body: JSON.stringify({ shopId: pending.shopId, sourceShopId: pending.sourceShopId, items: pending.items }),
    });
    value = await response.json();
  } catch {
    throw new MovementDestinationRequestError("The save could not be confirmed. Check this same change again.", true);
  }
  if (!response.ok && response.status >= 400 && response.status < 500 && isRecord(value) && typeof value.error === "string") {
    sessionStorage.removeItem(storageKey(masterId));
    throw new MovementDestinationRequestError(value.error, false, typeof value.itemId === "string" ? value.itemId : undefined);
  }
  const ids = pending.items.map(item => item.id);
  if (!response.ok || !isRecord(value) || value.shopId !== pending.shopId ||
      !Array.isArray(value.movedIds) || value.movedIds.length !== ids.length ||
      !value.movedIds.every((id, index) => id === ids[index]) || !Array.isArray(value.records) ||
      !ids.every(id => (value.records as unknown[]).some(row => isRecord(row) && row.movementId === id && row.shopId === pending.shopId))) {
    throw new MovementDestinationRequestError("The save could not be confirmed. Check this same change again.", true);
  }
  sessionStorage.removeItem(storageKey(masterId));
  return { records: value.records, movedIds: ids, shopId: pending.shopId };
}
