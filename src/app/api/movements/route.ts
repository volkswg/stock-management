import { withPersistence } from "@/composition/postgres/route";
import { NextResponse } from "next/server";
import { createBusinessDatabase } from "@/composition/postgres/service";
import { listMovements, type MovementDateFilter } from "@/modules/inventory/server";
import { movementIdentificationCounts } from "@/modules/inventory/infrastructure/postgres/stock-transfers";

export const runtime = "nodejs";

async function GETOperation(request: Request): Promise<NextResponse> {
  const query = new URL(request.url).searchParams;
  const filter = parseDateFilter(query);
  if (!filter) {
    return NextResponse.json(
      { error: "Use YYYY-MM-DD for date, fromDate, and toDate." },
      { status: 400 },
    );
  }

  try {
    const records = await listMovements({
      filter,
      storage: createBusinessDatabase(),
    });
    if (query.get("includeIdentification") === "1") {
      const counts = await movementIdentificationCounts(records.map(({ id }) => id));
      return NextResponse.json({ records: records.map(record => {
        const identification = counts.get(record.id);
        return identification ? { ...record, identification } : record;
      }) });
    }
    return NextResponse.json({ records });
  } catch (error) {
    console.error("Failed to list movements", {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { error: "Failed to load movements." },
      { status: 500 },
    );
  }
}

function parseDateFilter(
  searchParams: URLSearchParams,
): MovementDateFilter | null {
  const date = optionalDate(searchParams.get("date"));
  const fromDate = optionalDate(searchParams.get("fromDate"));
  const toDate = optionalDate(searchParams.get("toDate"));
  if (date === null || fromDate === null || toDate === null) return null;
  return { date, fromDate, toDate };
}

function optionalDate(value: string | null): string | undefined | null {
  if (!value?.trim()) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export const GET = withPersistence(GETOperation);
