import {
  isMovementPhotoType, movementPhotoMaxBytes, webMovementItemId, webMovementItemKeyPrefix,
  type WebMovementItemOptions,
} from "../web-movement-item-contracts";

type PendingMovementItem = { key: string; shopId: string; fingerprint: string };
const route = (id: string) => `/api/movements/${encodeURIComponent(id)}/items`;
const storageKey = (id: string) => `stock:web-movement-item:${id.toUpperCase()}`;
const apiHeaders = { Accept: "application/json", "x-stock-edit-protocol": "row-v1" };

function message(value: unknown) {
  return value instanceof Error ? value.message : "Movement item request failed.";
}

export function pendingWebMovementItem(id: string): PendingMovementItem | undefined {
  const raw = sessionStorage.getItem(storageKey(id));
  if (raw === null) return undefined;
  const saved = JSON.parse(raw) as Partial<PendingMovementItem> | null;
  if (!saved || typeof saved.key !== "string" || !webMovementItemId(saved.key) ||
      typeof saved.shopId !== "string" || typeof saved.fingerprint !== "string") {
    throw new Error("The previous item request could not be read. Ask an operator before uploading another photo.");
  }
  return { key: saved.key, shopId: saved.shopId, fingerprint: saved.fingerprint };
}

export function clearWebMovementItem(id: string, pending: PendingMovementItem) {
  if (pendingWebMovementItem(id)?.key === pending.key) sessionStorage.removeItem(storageKey(id));
}

export async function webMovementItemOptions(id: string, signal: AbortSignal): Promise<WebMovementItemOptions> {
  const response = await fetch(route(id), { headers: apiHeaders, cache: "no-store", signal });
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : "Could not load destination shops.");
  return body;
}

export function webMovementPhotoError(photo: File) {
  if (!isMovementPhotoType(photo.type) || !photo.size) return "Select a JPEG, PNG or WebP photo.";
  if (photo.size > movementPhotoMaxBytes) return "The photo must be 4 MB or smaller.";
}

async function fingerprint(photo: File) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await photo.arrayBuffer()));
  return JSON.stringify([photo.name, photo.type, Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")]);
}

export async function submitWebMovementItem(id: string, shopId: string, photo: File) {
  const invalid = webMovementPhotoError(photo);
  if (invalid) throw new Error(invalid);
  const identity = await fingerprint(photo);
  const previous = pendingWebMovementItem(id);
  if (previous && (previous.shopId !== shopId || previous.fingerprint !== identity)) {
    throw new Error("Reselect the same original photo and shop to check the pending item.");
  }
  const pending = previous ?? { key: webMovementItemKeyPrefix + crypto.randomUUID(), shopId, fingerprint: identity };
  sessionStorage.setItem(storageKey(id), JSON.stringify(pending));
  const form = new FormData();
  form.set("shopId", shopId);
  form.set("photo", photo);
  try {
    const response = await fetch(route(id), {
      method: "POST", headers: { ...apiHeaders, "Idempotency-Key": pending.key }, body: form,
    });
    const body = await response.json().catch(() => undefined);
    if (!response.ok && body?.code === "movement_item_not_uploaded") {
      // Only the handler's explicit pre-upload rejection proves no item/photo was written.
      clearWebMovementItem(id, pending);
      return { error: typeof body.error === "string" ? body.error : "This item was not added." };
    }
    if (!response.ok || body?.itemId !== webMovementItemId(pending.key) || body?.shopId !== shopId) {
      throw new Error(typeof body?.error === "string" ? body.error : "The item upload could not be confirmed.");
    }
    clearWebMovementItem(id, pending);
    return { itemId: body.itemId as string };
  } catch (error) {
    throw new Error(`${message(error)} Check the same item before trying a different photo. Reference: ${pending.key}.`);
  }
}
