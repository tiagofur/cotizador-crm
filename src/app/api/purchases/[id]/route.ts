import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { requireInternalActor } from '@/lib/server/tasks/http';
import { getPurchaseById, updatePurchase } from '@/lib/server/purchases';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;

  const { id } = await params;
  const purchase = await getPurchaseById(id);
  if (!purchase) return NextResponse.json({ error: 'Orden de compra no encontrada' }, { status: 404 });
  return NextResponse.json({ purchase });
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });

  const result = await updatePurchase(id, body, auth.user);
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result);
}
