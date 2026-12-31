import { NextRequest, NextResponse } from 'next/server';
import { requireInternalActor } from '@/lib/server/tasks/http';
import { getOrderConsumption, saveOrderConsumption } from '@/lib/server/consumption';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const result = await getOrderConsumption(id, auth.user.role === 'ADMIN');
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result);
}

export async function PUT(req: NextRequest, { params }: Params) {
  const auth = await requireInternalActor(req);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });

  const result = await saveOrderConsumption(id, body, auth.user);
  if ('error' in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result);
}
