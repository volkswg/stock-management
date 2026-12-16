import "server-only";
import { transaction } from "@/infrastructure/persistence/postgres/database";
import { suggestMovementProduct } from "./application/suggest-movement-product";
import { readMovementAICandidates, readMovementAIExclusionKey, readMovementAIPhoto, readMovementSamePhoto, readMovementPhotoMatches } from "./infrastructure/postgres/movement-ai";
import { MovementAICapacityExceeded, MovementAIServiceError, movementAIConnection, movementPhotoForAI, rankMovementAICandidates, readMovementAIClues, searchMovementProductPhotos } from "./infrastructure/movement-ai-bridge";
import type { MovementAIResult } from "./movement-ai-contracts";

export { movementAIConnection, MovementAICapacityExceeded, MovementAIServiceError } from "./infrastructure/movement-ai-bridge";
export { orderImageSearchConnection, movementPhotoForAI, rankMovementAICandidates, readMovementAIClues, searchOrderPhotoCatalog } from "./infrastructure/movement-ai-bridge";
export type { OrderPhotoReference } from "./infrastructure/movement-ai-bridge";
export { suggestMovementProduct } from "./application/suggest-movement-product";
export class MovementAIUnavailable extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

type Connection = NonNullable<ReturnType<typeof movementAIConnection>>;
const cache = new Map<string, { at: number; value: MovementAIResult }>();
const pending = new Map<string, Promise<MovementAIResult>>();
const cacheMs = 5 * 60_000;

export async function runMovementAI(connection: Connection, master: string, item: string, seenProductIds: readonly string[] = []) {
  const read = () => transaction(false, async () => ({
    source: await readMovementAIPhoto(master, item),
    exclusionKey: await readMovementAIExclusionKey(connection.environment),
  }), { consistentRead: true });
  const { source, exclusionKey } = await read();
  if (!source) throw new MovementAIUnavailable("Movement item was not found.", 404);
  if (source.posted) throw new MovementAIUnavailable("Reverse the posted transfer before changing the product.", 409);
  const photo = movementPhotoForAI(source.imageUrl, 800, connection.environment);
  const photoId = source.photoId;
  if (!photoId || !photo) throw new MovementAIUnavailable("There is no readable saved photo. You can still search manually.", 422);
  const seen = new Set(seenProductIds);
  const identity = JSON.stringify([connection.environment, master, item, photoId, photo, exclusionKey, [...seen].sort()]);
  const assertCurrent = async () => {
    const latest = await read();
    if (!latest.source || latest.source.posted || latest.source.photoId !== photoId || latest.source.imageUrl !== source.imageUrl) {
      throw new MovementAIUnavailable("The movement photo or transfer changed. Refresh and try again.", 409);
    }
    if (latest.exclusionKey !== exclusionKey) {
      throw new MovementAIUnavailable("Product Master AI exclusions changed during the search. Try again.", 409);
    }
  };
  const cached = cache.get(identity);
  if (cached && Date.now() - cached.at < cacheMs) {
    return { ...cached.value, reused: true as const, usage: { calls: 0, inputTokens: 0, outputTokens: 0 } };
  }
  const prior = pending.get(identity);
  if (prior) {
    const result = await prior;
    await assertCurrent();
    return { ...result, reused: true as const, usage: { calls: 0, inputTokens: 0, outputTokens: 0 } };
  }
  // Do not hold a database transaction or a writer lock during model work.
  const production = connection.environment === "production";
  const signal = AbortSignal.timeout(production ? 57_000 : 41_000);
  const work = (async () => {
    let indexRefreshing = false;
    const result = await suggestMovementProduct({
      photo,
      findSamePhoto: production ? () => transaction(false, () => readMovementSamePhoto(photoId, seenProductIds)) : undefined,
      searchPhotos: production ? async (p, hasSavedMatch) => {
        const visual = await searchMovementProductPhotos(connection, p, exclusionKey, signal, seenProductIds).catch(error => {
          if (error instanceof MovementAIServiceError && error.code === "product_catalog_stale") {
            if (seen.size) throw error;
            indexRefreshing = true;
            return;
          }
          if (hasSavedMatch && (error instanceof MovementAIServiceError || error instanceof MovementAICapacityExceeded)) return;
          throw error;
        });
        if (!visual) return;
        return {
          suggestions: await transaction(false, () => readMovementPhotoMatches(visual.references.filter(row => !seen.has(row.productId)))),
          usage: visual.usage,
          ...(visual.unavailablePhotos ? { unavailablePhotos: visual.unavailablePhotos } : {}),
        };
      } : undefined,
      find: async clues => (await transaction(false, () => readMovementAICandidates(clues, connection.environment, seenProductIds))).map(row => ({ ...row, photo: movementPhotoForAI(row.imageUrl, 400, connection.environment) })),
      extract: p => readMovementAIClues(connection, p, signal),
      compare: (p, candidates) => rankMovementAICandidates(connection, p, candidates, signal),
    });
    await assertCurrent();
    if (!indexRefreshing && !result.additionalMatchesUnavailable) cache.set(identity, { value: result, at: Date.now() });
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
    return result;
  })();
  pending.set(identity, work);
  try { return await work; }
  finally { pending.delete(identity); }
}
