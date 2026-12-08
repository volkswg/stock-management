import { matchOrderItemPhoto } from "@/composition/order-photo-matching";
import { authorizeStaging } from "@/composition/postgres/route";
import { PersistenceFailure } from "@/infrastructure/persistence/postgres/database";
import { movementAIConnection, MovementAICapacityExceeded, MovementAIServiceError } from "@/modules/inventory/movement-ai-server";
import { OrderCatalogueError } from "@/modules/orders/product-catalogue-server";

export const runtime = "nodejs";
export const maxDuration = 45;

type Context = { params: Promise<{ id: string; itemId: string }> };
const recordId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const headers = { "Cache-Control": "no-store" };
const unavailable = "Photo matching is unavailable. Search by code or name.";

function allowed(environment: "preview" | "production", id: string, itemId: string) {
  return [id, itemId].every(value => recordId.test(value)) &&
    (environment === "preview" ? id.startsWith("UAT-") : !/^UAT-/i.test(id) && !/^UAT-/i.test(itemId));
}

export async function GET(request: Request, { params }: Context) {
  const connection = movementAIConnection();
  const { id, itemId } = await params;
  if (!connection || new URL(request.url).origin !== connection.origin ||
      !allowed(connection.environment, id, itemId)) return Response.json({ enabled: false }, { headers });
  try {
    authorizeStaging(request);
    return Response.json({ enabled: true }, { headers });
  } catch {
    return Response.json({ enabled: false }, { headers });
  }
}

export async function POST(request: Request, { params }: Context) {
  const fail = (error: string, status: number) => Response.json({ error }, { status, headers });
  const connection = movementAIConnection();
  if (!connection) return fail(unavailable, 404);
  if (new URL(request.url).origin !== connection.origin || request.headers.get("origin") !== connection.origin) {
    return fail("Open Inventra directly to search by photo.", 403);
  }
  const { id, itemId } = await params;
  if (!allowed(connection.environment, id, itemId)) return fail("Order item was not found.", 404);
  const revision = request.headers.get("if-match")?.match(/^"(0|[1-9]\d{0,18})"$/)?.[1];
  if (!revision) return fail("Reopen the dialog to use the latest order item.", 428);
  try {
    authorizeStaging(request);
    if (request.body) {
      const body = request.body.getReader();
      try {
        if (!(await body.read()).done) {
          void body.cancel().catch(() => {});
          return fail("Unexpected photo search input.", 400);
        }
      } finally {
        body.releaseLock();
      }
    }
    return Response.json(await matchOrderItemPhoto(connection, id, itemId, revision, request.signal), { headers });
  } catch (error) {
    if (error instanceof OrderCatalogueError) return fail(error.message, error.status);
    if (error instanceof PersistenceFailure) return fail(unavailable, error.status);
    if (error instanceof MovementAICapacityExceeded || (error instanceof MovementAIServiceError && error.status === 429)) {
      return fail("Photo matching is busy or has reached its limit. Try again later or search by code or name.", 429);
    }
    if (error instanceof MovementAIServiceError) {
      if (error.errorSource === "photo_download") return fail("AI couldn’t read a saved photo. Search by code or name.", error.status);
      return fail(unavailable, error.status);
    }
    return fail(unavailable, 502);
  }
}
