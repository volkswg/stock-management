import { withPersistence } from '@/composition/postgres/route';
import { createReceiving, ReceivingError } from '@/modules/inventory/receiving-server';
import type { ReconcileReceivingInput } from '@/modules/inventory/receiving-contracts';
export const runtime = 'nodejs';
type Context = { params: Promise<{ id: string }> };
async function execute(request: Request, { params }: Context) {
  const id = (await params).id.trim();
  if (!id || id.length > 200) return Response.json({ error: 'Order ID is required.', code: 'receiving_validation' }, { status: 400 });
  try {
    const service = createReceiving();
    if (request.method === 'GET' || request.method === 'HEAD') return Response.json(await service.review(id));
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReceivingError('Review the receiving details.');
    return Response.json({ result: await service.reconcile(id, body as ReconcileReceivingInput) });
  } catch (error) {
    if (error instanceof ReceivingError) return Response.json({ error: error.message, code: 'receiving_validation' }, { status: error.status });
    throw error;
  }
}
export const GET = withPersistence(execute);
export const POST = withPersistence(execute);
