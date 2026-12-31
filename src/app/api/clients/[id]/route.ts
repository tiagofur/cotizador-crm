import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { clientInclude, serializeClient, parseStage, parseKind, parseDateInput } from '@/lib/server/crm';
import { moveAutoTasksToOwner } from '@/lib/server/tasks/auto';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const denied = await requireRole(_req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const client = await db.client.findUnique({ where: { id }, include: clientInclude });
  if (!client) return NextResponse.json({ error: 'Cliente no encontrado' }, { status: 404 });
  return NextResponse.json(serializeClient(client));
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  try {
    const body = await req.json();
    const data: Record<string, unknown> = {};
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return NextResponse.json({ error: 'El nombre no puede estar vacío' }, { status: 400 });
      data.name = name;
    }
    if (body.stage !== undefined) {
      const stage = parseStage(body.stage);
      if (!stage) return NextResponse.json({ error: 'Etapa inválida' }, { status: 400 });
      data.stage = stage;
    }
    if (body.kind !== undefined) {
      const kind = parseKind(body.kind);
      if (!kind) return NextResponse.json({ error: 'Tipo inválido' }, { status: 400 });
      data.kind = kind;
      // Un distribuidor que ya tiene portal, clientes finales o proyectos no puede dejar de serlo:
      // su acceso y sus documentos quedarían colgando de una ficha que ya no aparece en su pestaña
      if (kind !== 'DISTRIBUIDOR') {
        const current = await db.client.findUnique({ where: { id }, select: { kind: true } });
        if (current?.kind === 'DISTRIBUIDOR') {
          const [portalUsers, endCustomers, projects] = await Promise.all([
            db.user.count({ where: { clientId: id, role: 'DISTRIBUIDOR' } }),
            db.endCustomer.count({ where: { distributorId: id } }),
            db.quotation.count({ where: { clientId: id, source: 'DISTRIBUIDOR' } }),
          ]);
          const blocked = portalUsers > 0
            ? 'Este distribuidor tiene acceso al portal: quita el acceso antes de cambiarlo de tipo'
            : endCustomers > 0
              ? `Tiene ${endCustomers} cliente(s) final(es) en su portal; no se puede cambiar de tipo`
              : projects > 0
                ? `Tiene ${projects} proyecto(s) en su portal; no se puede cambiar de tipo`
                : null;
          if (blocked) return NextResponse.json({ error: blocked }, { status: 409 });
        }
      }
    }
    for (const k of ['company', 'phone', 'email', 'address', 'city', 'notes'] as const) {
      if (body[k] !== undefined) data[k] = body[k] ? String(body[k]).trim() || null : null;
    }
    if (body.discountPercent !== undefined) {
      data.discountPercent =
        body.discountPercent === null || body.discountPercent === ''
          ? null
          : Math.max(0, Math.min(100, Number(String(body.discountPercent).replace(',', '.')) || 0));
    }
    if (body.lastContactAt !== undefined) data.lastContactAt = parseDateInput(body.lastContactAt, 'patch');
    if (body.nextFollowUpAt !== undefined) data.nextFollowUpAt = parseDateInput(body.nextFollowUpAt, 'patch');
    let prevOwnerId: string | null | undefined;
    if (body.ownerId !== undefined) {
      const prev = await db.client.findUnique({ where: { id }, select: { ownerId: true } });
      prevOwnerId = prev?.ownerId;
      const raw = typeof body.ownerId === 'string' ? body.ownerId.trim() : '';
      if (!raw) {
        data.ownerId = null;
      } else {
        const owner = await db.user.findFirst({
          where: { id: raw, active: true, role: { in: ['ADMIN', 'TIENDA'] } },
          select: { id: true },
        });
        if (!owner) {
          return NextResponse.json({ error: 'Responsable inválido' }, { status: 400 });
        }
        data.ownerId = owner.id;
      }
    }

    const client = await db.client.update({ where: { id }, data, include: clientInclude });
    if (prevOwnerId !== undefined && prevOwnerId !== client.ownerId) {
      await moveAutoTasksToOwner(client.id, client.ownerId);
    }
    return NextResponse.json(serializeClient(client));
  } catch {
    return NextResponse.json({ error: 'Error al actualizar el cliente' }, { status: 400 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const denied = await requireRole(_req, 'ADMIN');
  if (denied) return denied;
  const { id } = await params;
  try {
    const [quotations, portalUser, endCustomers] = await Promise.all([
      db.quotation.count({ where: { clientId: id } }),
      db.user.count({ where: { clientId: id } }),
      db.endCustomer.count({ where: { distributorId: id } }),
    ]);
    if (quotations > 0) {
      return NextResponse.json(
        { error: `No se puede eliminar: el cliente tiene ${quotations} cotización(es). Elimina o desvincula las cotizaciones primero.` },
        { status: 409 }
      );
    }
    // Un distribuidor con portal arrastra su lista de clientes finales: no se borra nada en cascada sin querer
    if (portalUser > 0) {
      return NextResponse.json(
        { error: 'No se puede eliminar: este cliente tiene acceso al portal. Quita el acceso primero.' },
        { status: 409 }
      );
    }
    if (endCustomers > 0) {
      return NextResponse.json(
        { error: `No se puede eliminar: tiene ${endCustomers} cliente(s) final(es) registrados en el portal.` },
        { status: 409 }
      );
    }
    await db.client.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Error al eliminar el cliente' }, { status: 400 });
  }
}
