import dayjs, { type Dayjs } from "dayjs";
import type { MovementDateFilter, ProductMovementMasterRecord } from "@/modules/inventory/contracts";
import { formatBangkokDate } from "./format";

export function readMovementFilters(params: Pick<URLSearchParams, "get">): MovementDateFilter {
  const date = (key: string) => {
    const value = params.get(key);
    return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  };
  return { date: date("date"), fromDate: date("fromDate"), toDate: date("toDate") };
}

export function movementFilterQuery(filters: MovementDateFilter): string {
  const params = new URLSearchParams();
  if (filters.date) params.set("date", filters.date);
  if (filters.fromDate) params.set("fromDate", filters.fromDate);
  if (filters.toDate) params.set("toDate", filters.toDate);
  return params.toString();
}

export function movementMonthQuery(date: Dayjs): string {
  return movementFilterQuery({
    fromDate: date.startOf("month").format("YYYY-MM-DD"),
    toDate: date.endOf("month").format("YYYY-MM-DD"),
  });
}

export function movementMonthForPackingDate(packingDate?: string): string {
  const date = packingDate ? formatBangkokDate(packingDate) : "";
  return date ? movementMonthQuery(dayjs(date)) : "";
}

export function movementDetailHref(id: string, scope: string, shop?: string): string {
  const params = new URLSearchParams(scope);
  if (shop) params.set("shop", shop);
  const query = params.toString();
  return `/movements/${encodeURIComponent(id)}${query ? `?${query}` : ""}`;
}

type OrderedMovement = Pick<ProductMovementMasterRecord, "id" | "packingDate">;

export function byNewestMovement(a: OrderedMovement, b: OrderedMovement): number {
  return Date.parse(b.packingDate) - Date.parse(a.packingDate) ||
    b.packingDate.localeCompare(a.packingDate) || a.id.localeCompare(b.id);
}

// Share the last loaded order between the client-side list and details. Only IDs
// are retained, in memory, so stepping through a month doesn't refetch its details.
let recent: { scope: string; ids: readonly string[]; expiresAt: number } | undefined;

export function rememberMovementOrder(scope: string, records: readonly OrderedMovement[]): readonly string[] {
  const ids = [...records].sort(byNewestMovement).map(({ id }) => id);
  if (scope) recent = { scope, ids, expiresAt: Date.now() + 60_000 };
  return ids;
}

export function recentMovementOrder(scope: string, current: string): readonly string[] | undefined {
  const id = current.toUpperCase();
  return recent?.scope === scope && Date.now() < recent.expiresAt &&
    recent.ids.some(value => value.toUpperCase() === id) ? recent.ids : undefined;
}
