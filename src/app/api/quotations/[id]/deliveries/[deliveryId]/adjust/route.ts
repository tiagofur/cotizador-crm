/* Ajuste de una entrega: corrige una entrega ya hecha sin borrarla. El ajuste apunta a la entrega,
   la resta completa y exige motivo; para corregir, se ajusta y se registra la entrega correcta.
   Ver docs/ENTREGAS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { isUniqueViolation } from '@/lib/server/payments';
import { progressFor } from '@/lib/server/deliveries';
import { parseDeliveryDate } from '@/lib/server/queries';
import { recordAudit } from '@/lib/server/audit';

type Params = { params: Promise<{ id: string; deliveryId: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id, deliveryId } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return NextResponse.json({ error: 'El motivo del ajuste es obligatorio' }, { status: 400 });
  if (reason.length > 300) return NextResponse.json({ error: 'El motivo no puede pasar de 300 caracteres' }, { status: 400 });
  const adjustedAt = typeof body.deliveredAt === 'string' ? parseDeliveryDate(body.deliveredAt) : new Date();
  if (!adjustedAt) return NextResponse.json({ error: 'La fecha del ajuste no es válida' }, { status: 400 });
  if (adjustedAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    return NextResponse.json({ error: 'La fecha del ajuste no puede ser futura' }, { status: 400 });
  }

  const original = await db.delivery.findFirst({ where: { id: deliveryId, quotationId: id }, include: { lines: true, adjustment: { select: { id: true } } } });
  if (!original) return NextResponse.json({ error: 'Entrega no encontrada' }, { status: 404 });
  if (original.kind === 'AJUSTE') return NextResponse.json({ error: 'Un ajuste no se vuelve a ajustar: registra la entrega correcta' }, { status: 400 });
  if (original.adjustment) return NextResponse.json({ error: 'Esta entrega ya fue ajustada' }, { status: 409 });
  // Anular una entrega de la que parte un caso de posventa dejaría el caso sin origen
  if ((await db.warrantyCase.count({ where: { deliveryId: original.id } })) > 0) {
    return NextResponse.json({ error: 'De esta entrega parte un caso de posventa: no se puede ajustar mientras exista' }, { status: 409 });
  }

  const user = await getAuthUser(req);
  try {
    const adjustment = await db.delivery.create({
      data: {
        quotationId: id,
        kind: 'AJUSTE',
        adjustsId: original.id,
        deliveredAt: adjustedAt,
        orderRev: original.orderRev,
        receiverName: original.receiverName,
        mode: original.mode,
        address: original.address,
        installation: original.installation,
        reason,
        createdById: user?.id ?? null,
        createdByName: user?.name ?? null,
        lines: { create: original.lines.map((l) => ({ lineKey: l.lineKey, label: l.label, qty: l.qty })) },
      },
      include: { lines: true },
    });
    const q = await db.quotation.findUnique({ where: { id }, select: { folio: true, orderCode: true } });
    await recordAudit({
      user,
      action: 'DELIVERY_ADJUSTED',
      entity: 'Delivery',
      entityId: deliveryId,
      summary: `Ajuste de entrega en ${q?.orderCode ?? q?.folio ?? id}: ${reason}`,
    });
    return NextResponse.json({ delivery: adjustment, progress: await progressFor(id) }, { status: 201 });
  } catch (e) {
    // Dos ajustes simultáneos de la misma entrega: la clave única deja pasar solo uno
    if (isUniqueViolation(e)) return NextResponse.json({ error: 'Esta entrega ya fue ajustada' }, { status: 409 });
    return NextResponse.json({ error: 'No se pudo registrar el ajuste' }, { status: 500 });
  }
}
