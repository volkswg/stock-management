import type { ReceivingEntry, ReceivingItem, ReceivingLocation, ReconcileReceivingInput } from '../receiving-contracts';
export class ReceivingError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export function receivingId(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value) > BigInt("9223372036854775807")) throw new ReceivingError('Invalid record ID.');
  return value;
}
export function wholeQuantity(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value) || BigInt(value) > BigInt("9007199254740991")) throw new ReceivingError('Received quantities must be non-negative safe whole numbers.');
  return BigInt(value);
}
export function planReceiving(items: ReceivingItem[], input: ReconcileReceivingInput, locations: ReceivingLocation[]): ReceivingEntry[] {
  if (!input || !['reconcile', 'reverse'].includes(input.mode) || typeof input.note !== 'string' || input.note.length > 1000 || !Array.isArray(input.items) || !input.items.length || input.items.length > 200) throw new ReceivingError('Choose up to 200 items and enter a note up to 1,000 characters.');
  if (input.mode === 'reconcile' && !locations.some(l => l.id === input.locationId)) throw new ReceivingError('Choose an available receiving location.');
  const found = new Map(items.map(item => [item.id, item])), seen = new Set<string>();
  return input.items.flatMap(selected => {
    if (!selected || typeof selected.id !== 'string' || seen.has(selected.id)) throw new ReceivingError('Choose each order item only once.');
    seen.add(selected.id);
    const item = found.get(selected.id);
    if (!item) throw new ReceivingError('An order item is unavailable. Refresh before confirming.', 409);
    const previous = wholeQuantity(item.received?.quantity ?? '0');
    if (selected.revision !== item.revision || selected.expectedReceived !== previous.toString()) throw new ReceivingError('This order item or its receipt changed. Refresh and review before confirming.', 409);
    if (input.mode === 'reverse' && !item.received) throw new ReceivingError('This item has no confirmed receipt to reverse.');
    if (input.mode === 'reconcile' && (!item.active || !item.productId || !item.productActive)) throw new ReceivingError('Link each selected item to an available Product Master record first.', 409);
    const quantity = input.mode === 'reverse' ? BigInt("0") : wholeQuantity(item.deliveredQuantity);
    const productId = input.mode === 'reverse' ? item.received!.productId : item.productId!;
    const locationId = input.mode === 'reverse' ? item.received!.locationId : input.locationId!;
    if (previous > BigInt("0") && (productId !== item.received!.productId || locationId !== item.received!.locationId)) throw new ReceivingError('Reverse the previous receipt before changing its product or location.', 409);
    const delta = quantity - previous;
    if (delta < BigInt("0") && !input.note.trim()) throw new ReceivingError('Enter a correction reason before reducing or reversing received stock.');
    return delta === BigInt("0") ? [] : [{ itemId: item.id, productId, locationId, previous: previous.toString(), quantity: quantity.toString(), delta: delta.toString() }];
  });
}
