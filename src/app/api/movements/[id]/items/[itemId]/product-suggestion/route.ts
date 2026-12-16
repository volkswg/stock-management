import { authorizeStaging } from "@/composition/postgres/route";
import { PersistenceFailure } from "@/infrastructure/persistence/postgres/database";
import { isMovementAIProductId, movementAIIdsAllowed, movementAIMaxSeenProducts } from "@/modules/inventory/movement-ai-contracts";
import { MovementAICapacityExceeded, movementAIConnection, MovementAIServiceError, MovementAIUnavailable, runMovementAI } from "@/modules/inventory/movement-ai-server";

export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "no-store" };
type Context = { params: Promise<{ id: string; itemId: string }> };

export async function GET(request: Request, { params }: Context) {
  const connection = movementAIConnection(), { id, itemId } = await params;
  const enabled = !!connection && new URL(request.url).origin === connection.origin &&
    movementAIIdsAllowed(connection.environment, id, itemId);
  if (enabled) {
    try { authorizeStaging(request); }
    catch { return Response.json({ enabled: false }, { status: 401, headers }); }
  }
  return Response.json({ enabled }, { headers });
}

export async function POST(request: Request, { params }: Context) {
  const connection = movementAIConnection();
  if (!connection) return failure("AI suggestions are unavailable. Search manually.", 404);
  const url = new URL(request.url);
  if (url.origin !== connection.origin || request.headers.get("origin") !== connection.origin) return failure("Open Inventra directly to request a suggestion.", 403);
  // The browser can only tell the server which Product Master IDs to skip.
  if (!await emptyRequestBody(request)) return failure("Unexpected request input.", 400);
  const seenProductIds = url.searchParams.getAll("seen");
  if (seenProductIds.length > movementAIMaxSeenProducts || !seenProductIds.every(isMovementAIProductId) ||
    new Set(seenProductIds).size !== seenProductIds.length) return failure("Invalid previously suggested products.", 400);
  const { id, itemId } = await params;
  if (!movementAIIdsAllowed(connection.environment, id, itemId)) return failure("Movement item was not found.", 404);
  try {
    authorizeStaging(request);
    return Response.json(await runMovementAI(connection, id, itemId, seenProductIds), { headers });
  } catch (error) {
    if (error instanceof MovementAIUnavailable) return failure(error.message, error.status);
    if (error instanceof MovementAIServiceError) return Response.json({
      error: error.message, code: error.code, errorSource: error.errorSource,
      phase: error.phase, ...(error.engineHttpStatus !== undefined ? { engineHttpStatus: error.engineHttpStatus } : {}),
    }, { status: error.status, headers });
    if (error instanceof MovementAICapacityExceeded) return failure("The AI limit was reached or the bridge is busy. Search manually.", 429);
    if (error instanceof PersistenceFailure) return failure("AI suggestions are unavailable. Search manually.", error.status);
    return failure("AI couldn’t compare this photo right now. Search manually.", 502);
  }
}
async function emptyRequestBody(request: Request) {
  // The platform can expose a closed stream even when the browser sends no bytes.
  // Read until EOF or the first nonempty chunk and never parse a supplied body.
  if (!request.body) return true;
  const reader = request.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      if (value.byteLength) {
        void reader.cancel().catch(() => {});
        return false;
      }
    }
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
}

function failure(error: string, status: number) { return Response.json({ error }, { status, headers }); }
