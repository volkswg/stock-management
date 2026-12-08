import { authorizeStaging } from "@/composition/postgres/route";
import { PersistenceFailure } from "@/infrastructure/persistence/postgres/database";
import { MovementAICapacityExceeded, MovementAIServiceError, orderImageSearchConnection } from "@/modules/inventory/movement-ai-server";
import { maxOrderSearchImageBytes } from "@/modules/orders/order-image-search-contract";
import { searchOrdersByImage } from "@/modules/orders/order-image-search-server";

export const runtime = "nodejs";
export const maxDuration = 45;

const headers = { "Cache-Control": "no-store" };
const unavailable = "Order photo search is unavailable. You can still search by text.";

export function GET(request: Request) {
  try {
    const enabled = orderImageSearchConnection()?.origin === new URL(request.url).origin;
    if (enabled) authorizeStaging(request);
    return Response.json({ enabled }, { headers });
  } catch {
    return Response.json({ enabled: false }, { headers });
  }
}

export async function POST(request: Request) {
  const fail = (error: string, status: number) => Response.json({ error }, { status, headers });
  const connection = orderImageSearchConnection();
  if (!connection) return fail(unavailable, 404);
  if (new URL(request.url).origin !== connection.origin || request.headers.get("origin") !== connection.origin) {
    return fail("Open Inventra directly to search by photo.", 403);
  }
  const invalid = "Choose a readable product image.";
  const tooLarge = "The photo is too large. Choose a smaller image.";
  try {
    authorizeStaging(request);
    if (request.headers.get("content-type") !== "image/jpeg" || !request.body) return fail(invalid, 415);
    if (Number(request.headers.get("content-length")) > maxOrderSearchImageBytes) return fail(tooLarge, 413);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        bytes += part.value.byteLength;
        if (bytes > maxOrderSearchImageBytes) {
          void reader.cancel().catch(() => {});
          return fail(tooLarge, 413);
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    const image = Buffer.concat(chunks, bytes);
    if (image.length < 5 || image[0] !== 255 || image[1] !== 216 || image[2] !== 255 ||
        image[image.length - 2] !== 255 || image[image.length - 1] !== 217) return fail(invalid, 422);
    return Response.json(await searchOrdersByImage(connection, image, request.signal), { headers });
  } catch (error) {
    if (error instanceof PersistenceFailure) return fail(unavailable, error.status);
    if (error instanceof MovementAICapacityExceeded || (error instanceof MovementAIServiceError && error.status === 429)) {
      return fail("Photo search is busy or has reached its limit. Try again later or search by text.", 429);
    }
    if (error instanceof MovementAIServiceError) {
      return fail(error.code === "catalog_unavailable" ? error.message : unavailable, error.status);
    }
    return fail(unavailable, 502);
  }
}
