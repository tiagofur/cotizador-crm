import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { requireInternalActor } from '@/lib/server/tasks/http';
import { createSupplier, listSuppliers } from '@/lib/server/purchases';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const includeInactive = req.nextUrl.searchParams.get('includeInactive') !== '0';
  const suppliers = await listSuppliers(includeInactive);
  return NextResponse.json({ suppliers });
}

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });

  const result = await createSupplier(body, auth.user);
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
