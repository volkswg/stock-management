import "server-only";
import type { RecordValue, NativeRecord } from "@/infrastructure/persistence/postgres/native-records";
import { OrderStatus, type OrderListItem, type OrderProductImage } from "../../contracts";

export function mapOrderRow(row: NativeRecord): OrderListItem | undefined {
  const { id, status, seller, totalPrice, remark, createdAt, updatedAt, deletedAt, createdBy } = row;

  const normalizedId = toStringValue(id);
  const normalizedStatus = toStringValue(status);
  if (
    !normalizedId ||
    !isOrderStatus(normalizedStatus) ||
    toStringValue(deletedAt)
  ) {
    return undefined;
  }

  return {
    id: normalizedId,
    status: normalizedStatus,
    seller: toStringValue(seller),
    totalPrice: toPrice(totalPrice),
    remark: toStringValue(remark),
    createdAt: toStringValue(createdAt),
    updatedAt: toStringValue(updatedAt),
    createdBy: toStringValue(createdBy),
    shipmentId: null,
    productImages: [],
  };
}

export function mapOrderProductImageRow(
  row: NativeRecord,
): OrderProductImage | undefined {
  const product = mapOrderProductRow(row);
  return product?.imageUrl ? product : undefined;
}

export function mapOrderProductRow(row: NativeRecord): OrderProductImage | undefined {
  const { id, orderId, imageUrl, quoteQuantity, deliveredQuantity, productCode, createdAt, deletedAt } = row;
  const normalizedId = toStringValue(id);
  const normalizedOrderId = toStringValue(orderId);
  const normalizedImageUrl = toStringValue(imageUrl);
  if (
    !normalizedId ||
    !normalizedOrderId ||
    toStringValue(deletedAt)
  ) {
    return undefined;
  }

  return {
    id: normalizedId,
    orderId: normalizedOrderId,
    imageUrl: normalizedImageUrl,
    quoteQuantity: toStringValue(quoteQuantity),
    deliveredQuantity: toStringValue(deliveredQuantity),
    productCode: toStringValue(productCode),
    createdAt: toStringValue(createdAt),
  };
}

export function toStringValue(value: RecordValue | undefined): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

export function toPrice(value: RecordValue | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  const price = Number(value.replace(/,/g, ""));
  return Number.isFinite(price) ? price : null;
}

export function isOrderStatus(value: string): value is OrderStatus {
  return Object.values(OrderStatus).includes(value as OrderStatus);
}
