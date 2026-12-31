import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { furnitureInclude } from '@/lib/server/queries';
import { resolvePiecesForSave } from '@/lib/server/furniture-pieces';
import type { FurnitureInput } from '@/lib/types';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const furniture = await db.furniture.findMany({
    include: furnitureInclude,
    orderBy: { order: 'asc' },
  });
  return NextResponse.json(furniture);
}

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  try {
    const body = await req.json() as FurnitureInput;
    if (!body.code?.trim() || !body.name?.trim()) {
      return NextResponse.json({ error: 'Código y nombre son obligatorios' }, { status: 400 });
    }
    const width = Number(body.width) || 0;
    const height = Number(body.height) || 0;
    const depth = Number(body.depth) || 0;
    const depthDeduction = Math.max(0, Number(body.depthDeduction) || 0);
    const resolved = await resolvePiecesForSave({
      width,
      height,
      depth,
      depthDeduction,
      pieces: body.pieces || [],
    });
    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: 400 });
    }
    const maxOrder = await db.furniture.aggregate({ _max: { order: true } });
    const furniture = await db.furniture.create({
      data: {
        code: body.code.trim(),
        name: body.name.trim(),
        category: body.category?.trim() || 'Otro',
        lineId: body.lineId || null,
        width,
        height,
        depth,
        depthDeduction,
        imageUrl: body.imageUrl ?? null,
        notes: body.notes ?? null,
        appliesCountertop: !!body.appliesCountertop,
        countertopWidthM: Number(body.countertopWidthM) || 0,
        order: (maxOrder._max.order ?? 0) + 1,
        pieces: {
          create: resolved.data,
        },
        hardwareItems: {
          create: (body.hardware || []).map((h) => ({
            hardwareId: h.hardwareId,
            qty: Math.max(1, Number(h.qty) || 1),
          })),
        },
      },
      include: furnitureInclude,
    });
    return NextResponse.json(furniture, { status: 201 });
  } catch (e: unknown) {
    const msg = e instanceof Error && e.message.includes('Unique') ? 'Ya existe un mueble con ese código' : 'Error al crear mueble';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
