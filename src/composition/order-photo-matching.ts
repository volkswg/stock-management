import "server-only";
import { orderProducts } from "@/composition/order-products";
import { transaction } from "@/infrastructure/persistence/postgres/database";
import { matchProductsFromPhoto, movementAIConnection, movementPhotoForAI } from "@/modules/inventory/movement-ai-server";
import { OrderCatalogueError } from "@/modules/orders/product-catalogue-server";

type Connection = NonNullable<ReturnType<typeof movementAIConnection>>;

export async function matchOrderItemPhoto(
  connection: Connection, orderId: string, itemId: string, revision: string, requestSignal: AbortSignal,
) {
  const read = () => transaction(false, () => orderProducts().read(orderId, itemId));
  const changed = () => new OrderCatalogueError("Reopen the dialog to use the latest order item.", 409);
  const item = await read();
  if (item.revision !== revision) throw changed();
  const photo = movementPhotoForAI(item.imageUrl, 800, connection.environment);
  if (!photo) throw new OrderCatalogueError("This order item has no readable saved photo. Search by code or name.", 422);

  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(41_000)]);
  signal.throwIfAborted();
  const { suggestions } = await matchProductsFromPhoto(connection, photo, signal);
  signal.throwIfAborted();
  const latest = await read();
  if (latest.revision !== revision || latest.imageUrl !== item.imageUrl) throw changed();
  return { suggestions };
}
