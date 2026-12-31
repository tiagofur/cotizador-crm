import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { name?: string; order?: number; active?: boolean };
  const data: { name?: string; order?: number; active?: boolean } = {};
  if (body.name !== undefined) {
    const name = body.name.trim().replace(/\s+/g, ' ');
    if (!name || name.length > 40) return NextResponse.json({ error: 'Nombre inválido (1–40 caracteres)' }, { status: 400 });
    const dup = (await db.furnitureLine.findMany()).find(
      (l) => l.id !== id && l.name.localeCompare(name, 'es', { sensitivity: 'base' }) === 0
    );
    if (dup) return NextResponse.json({ error: `Ya existe la línea "${dup.name}"` }, { status: 409 });
    data.name = name;
  }
  if (body.order !== undefined && Number.isFinite(Number(body.order))) data.order = Number(body.order);
  if (body.active !== undefined) data.active = !!body.active;
  try {
    return NextResponse.json(await db.furnitureLine.update({ where: { id }, data }));
  } catch {
    return NextResponse.json({ error: 'Línea no encontrada' }, { status: 404 });
  }
}

/** Solo se borra una línea vacía; con muebles asignados se responde 409 y se usa PATCH active=false. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  const count = await db.furniture.count({ where: { lineId: id } });
  if (count > 0) {
    return NextResponse.json(
      { error: `La línea tiene ${count} mueble(s); reasígnalos o desactívala en lugar de borrarla` },
      { status: 409 }
    );
  }
  await db.furnitureLine.delete({ where: { id } }).catch(() => null);
  return NextResponse.json({ ok: true });
}
