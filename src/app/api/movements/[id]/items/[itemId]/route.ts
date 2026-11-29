import { withPersistence } from "@/composition/postgres/route";
import { NextResponse } from "next/server";
import { createBusinessDatabase } from "@/composition/postgres/service";
import { deleteMovementItem, updateMovementItem } from "@/modules/inventory/server";

import { assertTransferEditable, TransferError } from "@/modules/inventory/infrastructure/postgres/stock-transfers";

export const runtime = "nodejs";

async function PATCHOperation(
  request: Request,
  { params }: { params: Promise<{ id: string; itemId: string }> },
): Promise<NextResponse> {
  const { id, itemId } = await params;
  const movementMasterId = id.trim();
  const movementId = itemId.trim();
  const body = await readJson(request);
  const quantity = optionalString(body?.quantity);
  const remark = optionalString(body?.remark);
  const stockCounted = optionalBoolean(body?.stockCounted);
  const isNewArrival = optionalBoolean(body?.isNewArrival);

  if (!movementMasterId || !movementId || !body) {
    return badRequest("Movement and item IDs are required.");
  }
  if (body.stockCounted !== undefined && stockCounted === undefined) {
    return badRequest("Stock counted must be true or false.");
  }
  if (body.isNewArrival !== undefined && isNewArrival === undefined) {
    return badRequest("New arrival must be true or false.");
  }
  if (
    quantity === undefined &&
    remark === undefined &&
    stockCounted === undefined &&
    isNewArrival === undefined
  ) {
    return badRequest(
      "Quantity, note, stock counted, or new arrival is required.",
    );
  }
  if (body.quantity !== undefined && !quantity) {
    return badRequest("Quantity is required.");
  }

  try {
    if (quantity !== undefined || remark !== undefined) await assertTransferEditable(movementMasterId,movementId);
    const records = await updateMovementItem({
      storage: createBusinessDatabase(),
      movementId,
      movementMasterId,
      quantity,
      remark,
      stockCounted,
      isNewArrival,
    });
    if (!records) {
      return NextResponse.json(
        { error: "Movement item was not found." },
        { status: 404 },
      );
    }
    return NextResponse.json({
      record: records.find(
        (record) => record.movementId.toUpperCase() === movementId.toUpperCase(),
      ),
      records,
    });
  } catch (error) {
    if (error instanceof TransferError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Failed to update movement item", {
      error: error instanceof Error ? error.message : String(error),
      movementId,
      movementMasterId,
    });
    return NextResponse.json(
      { error: "Failed to update movement item." },
      { status: 500 },
    );
  }
}

async function DELETEOperation(
  _request: Request,
  { params }: { params: Promise<{ id: string; itemId: string }> },
): Promise<NextResponse> {
  const { id, itemId } = await params;
  const movementMasterId = id.trim();
  const movementId = itemId.trim();
  if (!movementMasterId || !movementId) return badRequest("Movement and item IDs are required.");
  try {
    await assertTransferEditable(movementMasterId,movementId);
    const records = await deleteMovementItem({
      storage: createBusinessDatabase(),
      movementMasterId,
      movementId,
    });
    return NextResponse.json({ records });
  } catch (error) {
    if (error instanceof TransferError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Failed to delete movement item", {
      movementId, movementMasterId,
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: "Failed to delete movement item. Refresh to check its current state before retrying." }, { status: 500 });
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

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function badRequest(error: string): NextResponse {
  return NextResponse.json({ error }, { status: 400 });
}

export const PATCH = withPersistence(PATCHOperation);
export const DELETE = withPersistence(DELETEOperation);
