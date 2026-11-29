import type { ReceivingItem, ReceivingLocation, ReceivingEntry, ReceivingResult, ProductReceiptBalance, ProductReceiptHistory } from '../../receiving-contracts';
export interface ReceivingStore {
  review(orderId: string, lock: boolean): Promise<ReceivingItem[] | undefined>;
  locations(): Promise<ReceivingLocation[]>;
  createLocation(name: string, shopId: string | null): Promise<ReceivingLocation>;
  post(orderId: string, note: string, entries: ReceivingEntry[]): Promise<ReceivingResult>;
  balances(productId: string): Promise<ProductReceiptBalance[]>;
  history(productId: string, before?: string): Promise<ProductReceiptHistory[]>;
}
