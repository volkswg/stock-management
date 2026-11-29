import type { ReceivingStore } from './ports/receiving';
import type { ReconcileReceivingInput } from '../receiving-contracts';
import { planReceiving, ReceivingError, receivingId } from '../domain/receiving';
export function receiving(store: ReceivingStore) {
  async function review(orderId: string) {
    const items = await store.review(orderId, false);
    if (!items) throw new ReceivingError('Order was not found.', 404);
    return { orderId, items, locations: await store.locations() };
  }
  return {
    review,
    async reconcile(orderId: string, input: ReconcileReceivingInput) {
      const items = await store.review(orderId, true);
      if (!items) throw new ReceivingError('Order was not found.', 404);
      const entries = planReceiving(items, input, await store.locations());
      return entries.length ? store.post(orderId, input.note.trim(), entries) : { reconciliationId: null, changedItems: 0 };
    },
    async createLocation(name: unknown, shopId: unknown) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 100 || (shopId !== null && (typeof shopId !== 'string' || !shopId.trim() || shopId.length > 200))) throw new ReceivingError('Enter a location name up to 100 characters and a valid shop.');
      return store.createLocation(name.trim(), shopId as string | null);
    },
    locations: () => store.locations(),
    async stock(id: string, before?: string) {
      const productId = receivingId(id);
      if (before !== undefined) receivingId(before);
      return { balances: await store.balances(productId), history: await store.history(productId, before) };
    },
  };
}
