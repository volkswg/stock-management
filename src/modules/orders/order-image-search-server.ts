import "server-only";
import { transaction } from "@/infrastructure/persistence/postgres/database";
import {
  movementPhotoForAI, orderImageSearchConnection, rankMovementAICandidates, readMovementAIClues, readOrderVisualCandidates, suggestMovementProduct,
} from "@/modules/inventory/movement-ai-server";
import type { OrderImageMatch } from "./order-image-search-contract";
import { readIndexedOrderImageCandidates, readOrderImageCandidates } from "./infrastructure/postgres/order-image-candidates";

type Connection = NonNullable<ReturnType<typeof orderImageSearchConnection>>;

export async function searchOrdersByImage(connection: Connection, image: Buffer, requestSignal: AbortSignal) {
  const photo = `data:image/jpeg;base64,${image.toString("base64")}`;
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(41_000)]);
  const shortlist = new Map<string, OrderImageMatch>();
  const visual = connection.environment === "production"
    ? readOrderVisualCandidates(connection, photo, signal)
      .catch(() => [])
      .then(references => references.length === 0 ? [] : transaction(false, () => readIndexedOrderImageCandidates(references)))
    : Promise.resolve([]);
  const model = suggestMovementProduct({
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
  const [modelResult, visualResult] = await Promise.allSettled([model, visual]);
  const byOrder = new Map<string, OrderImageMatch>();
  if (modelResult.status === "fulfilled") {
    for (const match of modelResult.value.suggestions) {
      const item = shortlist.get(match.id);
      if (item && !byOrder.has(item.orderId)) byOrder.set(item.orderId, item);
    }
  }
  if (visualResult.status === "fulfilled") {
    for (const item of visualResult.value) {
      if (!byOrder.has(item.orderId)) byOrder.set(item.orderId, { ...item, matchKind: "likely" });
    }
  }
  if (byOrder.size === 0 && modelResult.status === "rejected") throw modelResult.reason;
  if (byOrder.size === 0 && visualResult.status === "rejected") throw visualResult.reason;
  return { orders: [...byOrder.values()] };
}
