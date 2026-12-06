import { withPersistence } from "@/composition/postgres/route";
import { NextResponse } from "next/server";
import { createBusinessDatabase } from "@/composition/postgres/service";
import { getMovementItems, movementExists, markMovementDelivered, MovementQuantityRequiredError } from "@/modules/inventory/server";

import { movementPackingProducts } from "@/modules/inventory/infrastructure/postgres/stock-transfers";
import { readMovementPackingDate } from "@/modules/inventory/infrastructure/postgres/movements";

export const runtime = "nodejs";

async function GETOperation(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const movementMasterId = (await params).id.trim();
  if (!movementMasterId) {
    return NextResponse.json(
      { error: "Movement ID is required." },
      { status: 400 },
    );
  }
  try {
    const storage = createBusinessDatabase();
    const records = await getMovementItems({
      storage,
      movementMasterId,
    });
    if (records.length === 0 && !await movementExists({ storage, movementMasterId })) {
      return NextResponse.json(
        { error: "Movement was not found." },
        { status: 404 },
      );
    }
    const packing = await movementPackingProducts(movementMasterId);
    const packingDate = new URL(request.url).searchParams.get("includePackingDate") === "1"
      ? await readMovementPackingDate(storage, movementMasterId)
      : undefined;
    return NextResponse.json({
      records,
      ...(Object.keys(packing).length ? { packing } : {}),
      ...(packingDate ? { packingDate } : {}),
    });
  } catch (error) {
    return movementError("load", movementMasterId, error);
  }
}

async function PATCHOperation(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const movementMasterId = (await params).id.trim();
  const body = await readJson(request);
  if (!movementMasterId || body?.status !== "delivered") {
    return NextResponse.json(
      { error: "Movement ID and delivered status are required." },
      { status: 400 },
    );
  }
  try {
    const result = await markMovementDelivered({
      storage: createBusinessDatabase(),
      movementMasterId,
    });
    if (!result) {
      return NextResponse.json(
        { error: "Movement was not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof MovementQuantityRequiredError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return movementError("update", movementMasterId, error);
  }
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await request.json();
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function movementError(
  operation: string,
  movementMasterId: string,
  error: unknown,
): NextResponse {
  console.error(`Failed to ${operation} movement`, {
    error: error instanceof Error ? error.message : String(error),
    movementMasterId,
  });
  return NextResponse.json(
    { error: `Failed to ${operation} movement.` },
    { status: 500 },
  );
}

export const GET = withPersistence(GETOperation);
export const PATCH = withPersistence(PATCHOperation);
