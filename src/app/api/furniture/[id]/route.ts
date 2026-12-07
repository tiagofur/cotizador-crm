import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { furnitureInclude } from '@/lib/server/queries';
import type { FurnitureInput } from '@/lib/types';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const denied = await requireRole(_req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const furniture = await db.furniture.findUnique({ where: { id }, include: furnitureInclude });
  if (!furniture) return NextResponse.json({ error: 'Mueble no encontrado' }, { status: 404 });
  return NextResponse.json(furniture);
}

export async function PUT(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  try {
    const body = await req.json() as FurnitureInput;
    if (!body.code?.trim() || !body.name?.trim()) {
      return NextResponse.json({ error: 'Código y nombre son obligatorios' }, { status: 400 });
    }
    // Reemplazar piezas y herrajes por completo. Va en una sola transacción: si algo falla
    // a mitad de camino, el mueble no se queda sin su despiece.
    const furniture = await db.$transaction(async (tx) => {
      await tx.piece.deleteMany({ where: { furnitureId: id } });
      await tx.furnitureHardware.deleteMany({ where: { furnitureId: id } });
      return tx.furniture.update({
        where: { id },
        data: {
          code: body.code.trim(),
          name: body.name.trim(),
          category: body.category?.trim() || 'Otro',
          width: Number(body.width) || 0,
          height: Number(body.height) || 0,
          depth: Number(body.depth) || 0,
          imageUrl: body.imageUrl !== undefined ? body.imageUrl : undefined,
          notes: body.notes !== undefined ? body.notes : undefined,
          appliesCountertop: !!body.appliesCountertop,
          countertopWidthM: Number(body.countertopWidthM) || 0,
          active: body.active === undefined ? undefined : !!body.active,
          pieces: {
            create: (body.pieces || []).map((p, i) => ({
              name: p.name?.trim() || 'Pieza',
              code: p.code ?? null,
              qty: Math.max(1, Number(p.qty) || 1),
              length: Number(p.length) || 0,
              width: Number(p.width) || 0,
              materialId: p.materialId || null,
              isFront: !!p.isFront,
              grain: !!p.grain,
              bandLong1: !!p.bandLong1,
              bandLong2: !!p.bandLong2,
              bandShort1: !!p.bandShort1,
              bandShort2: !!p.bandShort2,
              order: i,
            })),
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
    });
    return NextResponse.json(furniture);
  } catch (e: unknown) {
    const msg = e instanceof Error && e.message.includes('Unique') ? 'Ya existe un mueble con ese código' : 'Error al actualizar mueble';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

/* Retirar del catálogo o reactivar, sin pasar por el editor de despiece */
export async function PATCH(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { active?: unknown } | null;
  if (!body || typeof body.active !== 'boolean') {
    return NextResponse.json({ error: 'Se esperaba { active: true | false }' }, { status: 400 });
  }
  try {
    const furniture = await db.furniture.update({ where: { id }, data: { active: body.active } });
    return NextResponse.json(furniture);
  } catch (e: unknown) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
      return NextResponse.json({ error: 'Mueble no encontrado' }, { status: 404 });
    }
    return NextResponse.json({ error: 'Error al actualizar mueble' }, { status: 400 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const denied = await requireRole(_req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  try {
    // Un mueble que ya se cotizó no se borra: las cotizaciones siguen necesitando su despiece.
    // Se saca del catálogo (deja de ofrecerse al cotizar) y se puede reactivar después.
    const used = await db.quotationItem.count({ where: { furnitureId: id } });
    if (used > 0) {
      await db.furniture.update({ where: { id }, data: { active: false } });
      return NextResponse.json({ ok: true, deactivated: true, used });
    }
    await db.furniture.delete({ where: { id } });
    return NextResponse.json({ ok: true, deactivated: false, used: 0 });
  } catch {
    return NextResponse.json({ error: 'Error al eliminar mueble' }, { status: 400 });
  }
}
