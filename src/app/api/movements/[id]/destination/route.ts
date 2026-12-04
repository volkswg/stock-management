import { NextResponse } from "next/server";
import { withPersistence } from "@/composition/postgres/route";
import { isDestinationUat, destinationUatShops } from "@/composition/destination-uat";
import { createBusinessDatabase } from "@/composition/postgres/service";
import { getMovementItems } from "@/modules/inventory/server";
import { changeMovementDestination, MovementDestinationError, readMovementDestinationOptions } from "@/modules/inventory/movement-destination-server";
import { maxMovementDestinationItems, type MovementDestinationChange } from "@/modules/inventory/movement-destination-contracts";
import { isRecord } from "@/shared/lib/is-record";

export const runtime = "nodejs";
type Params = { params: Promise<{ id: string }> };

async function GETOperation(_request: Request, {params}: Params) {
  const movementMasterId = (await params).id.trim();
  if (!movementMasterId) return NextResponse.json({ error: "Movement ID is required." }, { status: 400 });
  return NextResponse.json(await readMovementDestinationOptions(movementMasterId, isDestinationUat() ? destinationUatShops : undefined));
}

function parseDestinationChange(body: unknown): MovementDestinationChange | null {
  if (!isRecord(body)) return null;
  const validId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200 && v.trim() === v && !/[\u0000-\u001f\u007f]/.test(v);
  const { shopId, sourceShopId, items } = body;
  if (!validId(shopId) || !validId(sourceShopId) || shopId === sourceShopId ||
      !Array.isArray(items) || !items.length || items.length > maxMovementDestinationItems) return null;
  const parsed: MovementDestinationChange["items"] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!isRecord(item) || !validId(item.id) || typeof item.revision !== "string" ||
        !/^[1-9][0-9]{0,18}$/.test(item.revision) || seen.has(item.id)) return null;
    seen.add(item.id);
    parsed.push({ id: item.id, revision: item.revision });
  }
  return { shopId, sourceShopId, items: parsed };
}

async function PATCHOperation(request: Request, {params}: Params) {
  const movementMasterId = (await params).id.trim();
  const change = parseDestinationChange(await request.json().catch(() => null));
  if (!movementMasterId || !change) return NextResponse.json({ error: "Select a different shop and valid items from one shop." }, { status: 400 });
  try {
    await changeMovementDestination(movementMasterId, change);
    const records = await getMovementItems({ storage: createBusinessDatabase(), movementMasterId });
    return NextResponse.json({ shopId: change.shopId, movedIds: change.items.map(item => item.id), records });
  } catch (error) {
    if (error instanceof MovementDestinationError) {
      return NextResponse.json({ error: error.message, code: "movement_destination_conflict", itemId: error.itemId }, { status: 409 });
    }
    throw error;
  }
}

export const GET = withPersistence(GETOperation);
export const PATCH = withPersistence(PATCHOperation);
