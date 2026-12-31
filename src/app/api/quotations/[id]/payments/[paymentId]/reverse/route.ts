/* Revierte un cobro: crea un movimiento REVERSA enlazado al original, con motivo. El cobro
   original no se borra ni se edita. Ver docs/COBROS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { billableTotal } from '@/lib/payments';
import { isUniqueViolation, paymentSummary } from '@/lib/server/payments';
import { parseDeliveryDate } from '@/lib/server/queries';
import { recordAudit } from '@/lib/server/audit';

type Params = { params: Promise<{ id: string; paymentId: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id, paymentId } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return NextResponse.json({ error: 'Escribe el motivo de la reversa' }, { status: 400 });
  if (reason.length > 300) return NextResponse.json({ error: 'El motivo admite hasta 300 caracteres' }, { status: 400 });

  // Fecha de la reversa: la que manda la pantalla (día local de quien la captura) o el momento actual
  const reversedAt = typeof body.paidAt === 'string' ? parseDeliveryDate(body.paidAt) : new Date();
  if (!reversedAt) return NextResponse.json({ error: 'La fecha de la reversa no es válida' }, { status: 400 });
  if (reversedAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    return NextResponse.json({ error: 'La fecha de la reversa no puede ser futura' }, { status: 400 });
  }

  const original = await db.payment.findUnique({ where: { id: paymentId }, include: { reversal: true } });
  if (!original || original.quotationId !== id) {
    return NextResponse.json({ error: 'Cobro no encontrado en este pedido' }, { status: 404 });
  }
  if (original.kind !== 'COBRO') {
    return NextResponse.json({ error: 'Una reversa no se puede revertir; registra un cobro nuevo' }, { status: 400 });
  }
  if (original.reversal) {
    return NextResponse.json({ error: 'Este cobro ya fue revertido' }, { status: 409 });
  }

  const q = await db.quotation.findUniqueOrThrow({
    where: { id },
    select: { folio: true, orderCode: true, applyDistributor: true, source: true, totalWithIva: true, distributorTotal: true },
  });
  const orderTotal = billableTotal(q);
  const user = await getAuthUser(req);
  try {
    const reversal = await db.payment.create({
      data: {
        quotationId: id,
        kind: 'REVERSA',
        amount: original.amount,
        method: original.method,
        reference: original.reference,
        paidAt: reversedAt,
        reversesId: original.id,
        reason,
        createdById: user?.id ?? null,
        createdByName: user?.name ?? null,
      },
    });
    await recordAudit({
      user,
      action: 'PAYMENT_REVERSED',
      entity: 'Payment',
      entityId: reversal.id,
      summary: `Reversa registrada en ${q.orderCode ?? q.folio} por $${reversal.amount.toFixed(2)}: ${reason}`,
    });
    return NextResponse.json({ payment: reversal, summary: await paymentSummary(id, orderTotal) }, { status: 201 });
  } catch (e) {
    // Dos reversas simultáneas del mismo cobro: la clave única deja pasar solo una
    if (isUniqueViolation(e)) return NextResponse.json({ error: 'Este cobro ya fue revertido' }, { status: 409 });
    return NextResponse.json({ error: 'No se pudo registrar la reversa' }, { status: 500 });
  }
}
