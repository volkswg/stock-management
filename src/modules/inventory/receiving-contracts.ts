export type ReceivingLocation = { id: string; name: string; kind: 'warehouse' | 'shop'; shopId: string | null };
export type ReceivedPosition = { quantity: string; productId: string; locationId: string };
export type ReceivingItem = {
  id: string; revision: string; deliveredQuantity: string; productId: string | null;
  productName: string; productCode: string; active: boolean; productActive: boolean;
  received: ReceivedPosition | null;
};
export type ReceivingReview = { orderId: string; items: ReceivingItem[]; locations: ReceivingLocation[] };
export type ReconcileReceivingInput = {
  mode: 'reconcile' | 'reverse'; locationId: string | null; note: string;
  items: { id: string; revision: string; expectedReceived: string }[];
};
export type ReceivingEntry = { itemId: string; productId: string; locationId: string; previous: string; quantity: string; delta: string };
export type ReceivingResult = { reconciliationId: string | null; changedItems: number };
export type ProductReceiptBalance = { productId: string; locationId: string; locationName: string; quantity: string };
export type ProductReceiptHistory = {
  id: string; reconciliationId: string; orderId: string; itemId: string;
  locationName: string; delta: string; quantity: string; note: string; createdAt: string;
};
