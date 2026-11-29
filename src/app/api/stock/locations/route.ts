import { withPersistence } from '@/composition/postgres/route';
import { createReceiving, ReceivingError } from '@/modules/inventory/receiving-server';
import { readMovementShopDirectory } from '@/modules/expenses/server';
export const runtime = 'nodejs';
async function execute(request: Request) {
  try {
    const service = createReceiving();
    if (request.method === 'GET' || request.method === 'HEAD') return Response.json({ locations: await service.locations(), shops: (await readMovementShopDirectory()).filter(s => s.active && !s.deleted).map(s => ({ id: s.id, name: s.name })) });
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ReceivingError('Enter a receiving location.');
    const input = body as Record<string, unknown>;
    return Response.json({ location: await service.createLocation(input.name, input.shopId) });
  } catch (error) {
    if (error instanceof ReceivingError) return Response.json({ error: error.message, code: 'receiving_validation' }, { status: error.status });
    throw error;
  }
}
export const GET = withPersistence(execute);
export const POST = withPersistence(execute);
