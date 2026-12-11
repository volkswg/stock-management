import { authorizeStaging } from "@/composition/postgres/route";
import { PersistenceFailure } from "@/infrastructure/persistence/postgres/database";
import { movementAIConnection, MovementAICapacityExceeded, MovementAIServiceError, MovementAIUnavailable } from "@/modules/inventory/movement-ai-server";
import { runProductMovementSearch } from "@/modules/inventory/product-movement-search-server";

export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "no-store" };
type Context = { params: Promise<{ id: string }> };
const validProductId = (id: string) => /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= BigInt("9223372036854775807");
const validCursor = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export async function GET(request: Request, { params }: Context) {
  const connection = movementAIConnection();
  const { id } = await params;
  const enabled = connection?.environment === "production" && new URL(request.url).origin === connection.origin && validProductId(id);
  if (enabled) {
    try { authorizeStaging(request); }
    catch { return Response.json({ enabled: false }, { status: 401, headers }); }
  }
  return Response.json({ enabled }, { headers });
}

export async function POST(request: Request, { params }: Context) {
  const connection = movementAIConnection();
  if (connection?.environment !== "production") return failure("AI movement search is unavailable.", 404);
  const url = new URL(request.url);
  if (url.origin !== connection.origin || request.headers.get("origin") !== connection.origin) {
    return failure("Open Inventra directly to search for movements.", 403);
  }
  const { id } = await params;
  if (!validProductId(id)) return failure("Choose a Product Master record.", 400);
  const before = url.searchParams.get("before");
  if ((before !== null && !validCursor.test(before)) || !await emptyBody(request)) {
    return failure("Start the movement search again.", 400);
  }
  try {
    authorizeStaging(request);
    return Response.json(await runProductMovementSearch(connection, id, before, request.signal), { headers });
  } catch (error) {
    if (error instanceof MovementAIUnavailable || error instanceof MovementAIServiceError) {
      return failure(error.message, error.status);
    }
    if (error instanceof MovementAICapacityExceeded) return failure("Movement AI is busy or has reached its limit. Try again later.", 429);
    if (error instanceof PersistenceFailure) return failure("Movement search is unavailable.", error.status);
    return failure("Could not compare the movement photos. Try again.", 502);
  }
}

async function emptyBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return true;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      if (value.byteLength) {
        void reader.cancel().catch(() => {});
        return false;
      }
    }
  } catch { return false; }
  finally { reader.releaseLock(); }
}

function failure(error: string, status: number) {
  return Response.json({ error }, { status, headers });
}
