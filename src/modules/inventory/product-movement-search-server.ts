import "server-only";
import { transaction } from "@/infrastructure/persistence/postgres/database";
import type { OpenClawBridgeConnection } from "@/infrastructure/external/openclaw/bridge-client";
import { MovementAIUnavailable } from "./movement-ai-server";
import { movementAIIdsAllowed, productMovementPageSize, type ProductMovementSearch } from "./movement-ai-contracts";
import { movementPhotoForAI, searchUnlinkedMovementPhotos } from "./infrastructure/movement-ai-bridge";
import { readProductMovementReferences, readUnlinkedMovementPhotos } from "./infrastructure/postgres/movement-ai";

export async function runProductMovementSearch(
  connection: OpenClawBridgeConnection, productId: string, before: string | null, requestSignal: AbortSignal,
): Promise<ProductMovementSearch> {
  const { product, rows } = await transaction(false, async () => {
    const product = await readProductMovementReferences(productId);
    return { product, rows: product?.primary ? await readUnlinkedMovementPhotos(before) : [] };
  });
  if (!product) throw new MovementAIUnavailable("Choose an active Product Master record.", 404);
  const primary = movementPhotoForAI(product.primary, 800, "production");
  if (!primary) throw new MovementAIUnavailable("Save a readable Product Master reference photo before searching.", 422);

  const photos = [primary];
  const seen = new Set([new URL(primary).searchParams.get("id")]);
  for (const angle of product.angles) {
    const photo = movementPhotoForAI(angle, 400, "production");
    if (!photo) continue;
    const id = new URL(photo).searchParams.get("id");
    if (seen.has(id)) continue;
    seen.add(id);
    photos.push(photo);
    if (photos.length === 3) break;
  }
  const page = rows.slice(0, productMovementPageSize);
  const nextBefore = rows.length > productMovementPageSize ? page[page.length - 1].itemId : null;
  const candidates = page.flatMap(row => {
    if (!movementAIIdsAllowed("production", row.movementId, row.itemId)) return [];
    const photo = movementPhotoForAI(row.imageUrl, 240, "production");
    return photo ? [{ row, photo }] : [];
  });
  const skipped = page.length - candidates.length;
  if (!candidates.length) return { matches: [], nextBefore, scanned: page.length, unavailablePhotos: skipped, referenceCount: 0 };

  // Release the database connection before sending photos to the Mac.
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(57_000)]);
  const result = await searchUnlinkedMovementPhotos(connection, photos, candidates.map(candidate => candidate.photo), signal);
  const ranked = result.matches.map(({ position, score }) => ({ ...candidates[position].row, score }));
  const current = await transaction(false, async () => {
    const latest = await readProductMovementReferences(productId);
    if (!latest || latest.primary !== product.primary) throw new MovementAIUnavailable("The Product Master reference changed. Start the search again.", 409);
    return readUnlinkedMovementPhotos(null, ranked.map(match => match.itemId));
  });
  const byId = new Map(current.map(row => [row.itemId, row]));
  const matches = ranked.filter(match => {
    const row = byId.get(match.itemId);
    return row?.revision === match.revision && row.imageUrl === match.imageUrl && row.movementId === match.movementId;
  });
  return {
    matches, nextBefore, scanned: page.length,
    unavailablePhotos: skipped + result.unavailablePhotos,
    referenceCount: result.referenceCount,
  };
}
