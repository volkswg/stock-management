import type { ReceivingReview, ReconcileReceivingInput, ReceivingResult, ReceivingLocation, ProductReceiptBalance, ProductReceiptHistory } from './receiving-contracts';
type Pending = { version: 1; path: string; key: string; body: string };
const prefix = 'stock-receiving-pending:v1:';
const active = new Map<string, { body: string; promise: Promise<unknown> }>();
export class ReceivingRequestError extends Error {
  constructor(message: string, readonly uncertain = false) { super(message); }
}
export const receivingPath = (orderId: string) => '/api/orders/' + encodeURIComponent(orderId) + '/receiving';
export function pendingReceiving(path: string): Pending | null {
  const raw = sessionStorage.getItem(prefix + path);
  if (!raw) return null;
  let value: Pending;
  try { value = JSON.parse(raw); } catch { throw new ReceivingRequestError('The previous receiving request needs operator review.', true); }
  if (!value || value.version !== 1 || value.path !== path || !/^receiving:[a-f0-9-]{36}$/.test(value.key) || typeof value.body !== 'string' || !(path === '/api/stock/locations' || /^\/api\/orders\/[^/]+\/receiving$/.test(path))) throw new ReceivingRequestError('The saved receiving identity needs operator review.', true);
  return value;
}
async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { headers: { Accept: 'application/json', 'x-stock-edit-protocol': 'row-v1' }, cache: 'no-store', signal });
  const body = await response.json();
  if (!response.ok) throw new ReceivingRequestError(body.error || 'Could not load stock receiving.');
  return body;
}
async function send<T>(path: string, body: string): Promise<T> {
  const existing = pendingReceiving(path);
  if (existing && existing.body !== body) throw new ReceivingRequestError('Confirm the previous receiving request before changing its inputs.', true);
  const pending = existing ?? { version: 1 as const, path, body, key: 'receiving:' + crypto.randomUUID() };
  try {
    sessionStorage.setItem(prefix + path, JSON.stringify(pending));
    if (sessionStorage.getItem(prefix + path) !== JSON.stringify(pending)) throw Error();
  } catch { throw new ReceivingRequestError('Enable session storage before confirming stock receiving.'); }
  let response: Response, value;
  try {
    response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Idempotency-Key': pending.key, 'x-stock-edit-protocol': 'row-v1' }, body });
    value = await response.json();
  } catch { throw new ReceivingRequestError('The save is not confirmed. Retry the saved request without changing it.', true); }
  if (response.ok) {
    const valid = path === '/api/stock/locations' ? typeof value?.location?.id === 'string' : value?.result && (value.result.reconciliationId === null || typeof value.result.reconciliationId === 'string') && Number.isSafeInteger(value.result.changedItems) && value.result.changedItems >= 0;
    if (!valid) throw new ReceivingRequestError('The receiving response is unconfirmed. Retry the saved request.', true);
    try { sessionStorage.removeItem(prefix + path); } catch { throw new ReceivingRequestError('The saved result needs confirmation. Retry the saved request.', true); }
    return value;
  }
  const uncertain = !!existing || response.status >= 500 || value?.code !== 'receiving_validation';
  if (!uncertain) sessionStorage.removeItem(prefix + path);
  throw new ReceivingRequestError(value?.error || 'Stock receiving failed.', uncertain);
}
export function receivingMutation<T>(path: string, input: unknown): Promise<T> {
  const body = JSON.stringify(input), running = active.get(path);
  if (running) return running.body === body ? running.promise as Promise<T> : Promise.reject(new ReceivingRequestError('A different receiving request is still pending.', true));
  const promise = send<T>(path, body).finally(() => { if (active.get(path)?.promise === promise) active.delete(path); });
  active.set(path, { body, promise });
  return promise;
}
export function retryReceiving<T>(path: string) {
  const saved = pendingReceiving(path);
  if (!saved) throw new ReceivingRequestError('There is no saved receiving request.');
  return receivingMutation<T>(path, JSON.parse(saved.body));
}
export const reviewReceiving = (orderId: string, signal?: AbortSignal) => read<ReceivingReview>(receivingPath(orderId), signal);
export const reconcileReceiving = (orderId: string, input: ReconcileReceivingInput) => receivingMutation<{ result: ReceivingResult }>(receivingPath(orderId), input);
export const readReceivingLocations = () => read<{ locations: ReceivingLocation[]; shops: { id: string; name: string }[] }>('/api/stock/locations');
export const createReceivingLocation = (name: string, shopId: string | null) => receivingMutation<{ location: ReceivingLocation }>('/api/stock/locations', { name, shopId });
export const readProductReceipts = (id: string, before?: string) => read<{ balances: ProductReceiptBalance[]; history: ProductReceiptHistory[] }>('/api/products/' + encodeURIComponent(id) + '/stock' + (before ? '?before=' + encodeURIComponent(before) : ''));
