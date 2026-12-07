import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { distributorGuard, findOwnedCustomer, parseEndCustomer, serializeEndCustomer } from '@/lib/server/distributors';

type Params = { params: Promise<{ id: string }> };

const listInclude = { _count: { select: { quotations: true } } } as const;

/** Edita o archiva un cliente final. Solo si es del distribuidor que inició sesión. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const { id } = await params;
  const existing = await findOwnedCustomer(g.distributorId, id);
  if (!existing) return NextResponse.json({ error: 'Cliente no encontrado' }, { status: 404 });
  const parsed = parseEndCustomer(await req.json().catch(() => ({})), 'patch');
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const updated = await db.endCustomer.update({ where: { id }, data: parsed.data, include: listInclude });
  return NextResponse.json(serializeEndCustomer(updated));
}

/** Elimina un cliente final sin proyectos; con proyectos se archiva en su lugar. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const g = await distributorGuard(req);
  if (!g.ok) return g.response;
  const { id } = await params;
  const existing = await findOwnedCustomer(g.distributorId, id);
  if (!existing) return NextResponse.json({ error: 'Cliente no encontrado' }, { status: 404 });
  if (existing._count.quotations > 0) {
    return NextResponse.json(
      { error: 'Este cliente ya tiene proyectos. Archívalo en lugar de eliminarlo.' },
      { status: 409 }
    );
  }
  await db.endCustomer.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
