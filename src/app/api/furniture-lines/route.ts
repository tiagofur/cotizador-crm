import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const lines = await db.furnitureLine.findMany({ orderBy: [{ order: 'asc' }, { name: 'asc' }] });
  return NextResponse.json(lines);
}

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { name?: string };
  const name = body.name?.trim().replace(/\s+/g, ' ');
  if (!name) return NextResponse.json({ error: 'El nombre de la línea es obligatorio' }, { status: 400 });
  if (name.length > 40) return NextResponse.json({ error: 'El nombre es demasiado largo (máx. 40)' }, { status: 400 });

  // SQLite compara `unique` distinguiendo mayúsculas: se valida sin distinguirlas ("Closet" vs "closet")
  const existing = (await db.furnitureLine.findMany()).find(
    (l) => l.name.localeCompare(name, 'es', { sensitivity: 'base' }) === 0
  );
  if (existing) return NextResponse.json({ error: `Ya existe la línea "${existing.name}"` }, { status: 409 });

  const maxOrder = await db.furnitureLine.aggregate({ _max: { order: true } });
  const line = await db.furnitureLine.create({ data: { name, order: (maxOrder._max.order ?? -1) + 1 } });
  return NextResponse.json(line, { status: 201 });
}
