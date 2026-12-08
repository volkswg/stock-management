import "server-only";
import { transaction } from "@/infrastructure/persistence/postgres/database";
import {
  movementPhotoForAI, orderImageSearchConnection, rankMovementAICandidates, readMovementAIClues, searchOrderPhotoCatalog, suggestMovementProduct,
} from "@/modules/inventory/movement-ai-server";
import type { OrderImageMatch } from "./order-image-search-contract";
import { readIndexedOrderImageCandidates, readOrderImageCandidates } from "./infrastructure/postgres/order-image-candidates";

type Connection = NonNullable<ReturnType<typeof orderImageSearchConnection>>;

export async function searchOrdersByImage(connection: Connection, image: Buffer, requestSignal: AbortSignal) {
  const photo = `data:image/jpeg;base64,${image.toString("base64")}`;
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(41_000)]);
  if (connection.environment === "production") {
    const { references, unavailablePhotos } = await searchOrderPhotoCatalog(connection, photo, signal);
    const rows = references.length ? await transaction(false, () => readIndexedOrderImageCandidates(references)) : [];
    return { orders: rows.map(row => ({ ...row, matchKind: "likely" as const })), unavailablePhotos };
  }

  const shortlist = new Map<string, OrderImageMatch>();
  const result = await suggestMovementProduct({
    photo,
    extract: source => readMovementAIClues(connection, source, signal),
    find: async ({code,terms}) => {
      const candidates = await transaction(false, () => readOrderImageCandidates(code, terms, connection.environment === "preview"));
      return candidates.flatMap(({exact, ...row}) => {
        const reference = movementPhotoForAI(row.imageUrl, 400, connection.environment);
        if (!reference) return [];
        // The bridge sees a per-search ID, regardless of the original order item ID format.
        const id = String(shortlist.size + 1);
        shortlist.set(id, row);
        return [{
          id, exact, photo:reference, imageUrl:row.imageUrl,
          productCode:row.itemCode, productName:row.productName, variant:row.variant,
        }];
      });
    },
    compare: (source, candidates) => rankMovementAICandidates(connection, source, candidates, signal),
  });
  const byOrder = new Map<string, OrderImageMatch>();
  for (const match of result.suggestions) {
    const item = shortlist.get(match.id);
    if (item && !byOrder.has(item.orderId)) byOrder.set(item.orderId, item);
  }
  return { orders: [...byOrder.values()] };
}
