import { orderProducts } from "@/composition/order-products";
import { transaction } from "@/infrastructure/persistence/postgres/database";
import { OrderCatalogueError } from "@/modules/orders/product-catalogue-server";
import { orderPhotoForOpenClaw, productNameConnection, ProductNameCapacityExceeded, requestOpenClawProductName } from "@/modules/products/infrastructure/openclaw-name-suggestion";

export const runtime = "nodejs";
export const maxDuration = 45;

const headers = { "Cache-Control": "no-store" };
const unavailable = "AI suggestion unavailable. You can still enter a name manually.";
const photoUnavailable = "AI couldn’t read this order item’s photo. You can still enter a name manually.";
const invalidInput = "Check the product details and try again.";
const maxBytes = 4096;

export function GET(request: Request) {
  const connection = productNameConnection();
  return Response.json({ enabled: connection?.origin === new URL(request.url).origin }, { headers });
}

export async function POST(request: Request) {
  const connection = productNameConnection();
  if (!connection) return Response.json({ error: unavailable }, { status: 404, headers });
  if (new URL(request.url).origin !== connection.origin || request.headers.get("origin") !== connection.origin) {
    return Response.json({ error: "Open Stock Management directly." }, { status: 403, headers });
  }

  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") return Response.json({ error: "Expected product details." }, { status: 415, headers });
  if (Number(request.headers.get("content-length")) > maxBytes) {
    return Response.json({ error: "Product details are too long." }, { status: 413, headers });
  }

  let input: unknown;
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: invalidInput }, { status: 400, headers });
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        return Response.json({ error: "Product details are too long." }, { status: 413, headers });
      }
      chunks.push(chunk.value);
    }
    input = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
  } catch {
    return Response.json({ error: invalidInput }, { status: 400, headers });
  } finally {
    reader.releaseLock();
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !("details" in input) || typeof input.details !== "string" || input.details.length > 200 ||
      !("currentName" in input) || typeof input.currentName !== "string" || input.currentName.length > 200 ||
      !("variant" in input) || typeof input.variant !== "string" || input.variant.length > 100 ||
      ("imageUrl" in input && (typeof input.imageUrl !== "string" || input.imageUrl.length > 2048))) {
    return Response.json({ error: invalidInput }, { status: 400, headers });
  }

  const details = input.details.trim();
  const currentName = input.currentName.trim();
  const variant = input.variant.trim();
  let imageSource = "imageUrl" in input && typeof input.imageUrl === "string" ? input.imageUrl.trim() : "";
  if (connection.environment === "production") {
    const orderId = "orderId" in input ? input.orderId : undefined;
    const itemId = "itemId" in input ? input.itemId : undefined;
    const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id);
    if (!validId(orderId) || !validId(itemId)) {
      return Response.json({ error: "Choose an existing order item." }, { status: 400, headers });
    }
    try {
      const saved = await transaction(false, () => orderProducts().read(orderId, itemId));
      const savedPhoto = saved.imageUrl.trim();
      if (savedPhoto !== imageSource) {
        return Response.json({ code: "product_photo_changed", error: "Reopen the dialog to use the updated order photo." }, { status: 409, headers });
      }
      imageSource = savedPhoto;
    } catch (error) {
      if (error instanceof OrderCatalogueError && error.status === 404) {
        return Response.json({ error: "Order item was not found." }, { status: 404, headers });
      }
      return Response.json({ error: unavailable }, { status: 503, headers });
    }
  }
  const imageUrl = imageSource ? orderPhotoForOpenClaw(imageSource, connection) : undefined;
  if ((imageSource || connection.environment === "production") && !imageUrl) {
    return Response.json({ code: "product_photo_unavailable", error: photoUnavailable }, { status: 422, headers });
  }
  if (!imageUrl && details.length < 8 && currentName.length < 8) {
    return Response.json({ error: "Enter a few details about the product first." }, { status: 400, headers });
  }

  const context = [
    details && `Details: ${details}`,
    currentName && `Current name: ${currentName.slice(0, 75)}`,
    variant && `Variant: ${variant.slice(0, 90)}`,
  ].filter(Boolean).join("\n");
  try {
    const suggestion = await requestOpenClawProductName(connection, context, imageUrl, request.signal);
    return Response.json({ suggestion }, { headers });
  } catch (error) {
    if (error instanceof ProductNameCapacityExceeded) {
      return Response.json({ code: "product_name_busy", error: "AI suggestions are busy or have reached their limit. Try again later or enter a name manually." }, { status: 429, headers });
    }
    return Response.json(imageUrl ? { code: "product_photo_unavailable", error: photoUnavailable } : { error: unavailable }, { status: 502, headers });
  }
}
