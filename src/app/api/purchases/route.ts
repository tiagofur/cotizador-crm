import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { requireInternalActor } from '@/lib/server/tasks/http';
import { createPurchase, listPurchases } from '@/lib/server/purchases';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;

  const sp = req.nextUrl.searchParams;
  const purchases = await listPurchases({
    status: sp.get('status'),
    supplierId: sp.get('supplierId'),
    quotationId: sp.get('quotationId'),
  });
  return NextResponse.json({ purchases });
}

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });

  const result = await createPurchase(body, auth.user);
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
