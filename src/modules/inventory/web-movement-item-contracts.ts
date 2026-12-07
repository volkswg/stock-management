export const movementPhotoMaxBytes = 4_000_000;
export const movementPhotoExtensions = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const;
export const movementPhotoAccept = Object.keys(movementPhotoExtensions).join(",");
export type MovementPhotoType = keyof typeof movementPhotoExtensions;
export const webMovementItemKeyPrefix = "movement-item:";
export function webMovementItemId(key: string) {
  const uuid = key.slice(webMovementItemKeyPrefix.length);
  return key.startsWith(webMovementItemKeyPrefix) && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uuid)
    ? `MOVED-${uuid}` : undefined;
}
export function isMovementPhotoType(type: string): type is MovementPhotoType {
  return Object.hasOwn(movementPhotoExtensions, type);
}

export type WebMovementItemOptions = {
  sourceName: string;
  shops: { id: string; name: string }[];
};
