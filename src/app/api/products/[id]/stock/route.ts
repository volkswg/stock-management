import { withPersistence } from '@/composition/postgres/route';
import { createReceiving, ReceivingError } from '@/modules/inventory/receiving-server';
export const runtime = 'nodejs';
async function get(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try { return Response.json(await createReceiving().stock((await params).id, new URL(request.url).searchParams.get('before') ?? undefined)); }
  catch (error) {
    if (error instanceof ReceivingError) return Response.json({ error: error.message, code: 'receiving_validation' }, { status: error.status });
    throw error;
  }
}
export const GET = withPersistence(get);
