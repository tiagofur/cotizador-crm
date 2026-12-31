/* Cobros de un pedido: GET lista y saldo; POST registra un cobro. Ver docs/COBROS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { round2 } from '@/lib/num';
import { billableTotal, paymentInputProblem } from '@/lib/payments';
import { isUniqueViolation, listPayments, paymentSummary } from '@/lib/server/payments';
import { parseDeliveryDate } from '@/lib/server/queries';
import { recordAudit } from '@/lib/server/audit';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const q = await db.quotation.findUnique({
    where: { id },
    select: { applyDistributor: true, source: true, totalWithIva: true, distributorTotal: true, orderCode: true },
  });
  if (!q) return NextResponse.json({ error: 'Pedido no encontrado' }, { status: 404 });
  return NextResponse.json({ payments: await listPayments(id), summary: await paymentSummary(id, billableTotal(q)) });
}

export async function POST(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }
  const problem = paymentInputProblem({
    amount: body.amount,
    method: body.method,
    reference: body.reference,
    note: body.note,
    paidAt: body.paidAt,
  });
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const key = typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim() ? body.idempotencyKey.trim().slice(0, 80) : null;

  const q = await db.quotation.findUnique({
    where: { id },
    select: { id: true, folio: true, applyDistributor: true, source: true, totalWithIva: true, distributorTotal: true, orderCode: true, status: true },
  });
  if (!q) return NextResponse.json({ error: 'Pedido no encontrado' }, { status: 404 });
  const orderTotal = billableTotal(q);
  if (!q.orderCode) {
    return NextResponse.json({ error: 'Solo un pedido recibe cobros: convierte la cotización en pedido primero' }, { status: 400 });
  }
  if (q.status === 'CANCELADA') {
    return NextResponse.json({ error: 'El pedido está cancelado: no se registran cobros nuevos' }, { status: 400 });
  }

  // Reintento con la misma clave: devuelve el cobro ya registrado en vez de duplicarlo
  if (key) {
    const prior = await db.payment.findUnique({ where: { idempotencyKey: key } });
    if (prior) {
      if (prior.quotationId !== id) {
        return NextResponse.json({ error: 'Esa clave de reintento ya se usó en otro pedido' }, { status: 409 });
      }
      return NextResponse.json({ payment: prior, summary: await paymentSummary(id, orderTotal), replay: true });
    }
  }

  // Una fecha sin hora ('yyyy-MM-dd') se guarda a mediodía UTC para caer en el mismo día del calendario
  const paidAt = typeof body.paidAt === 'string' ? parseDeliveryDate(body.paidAt) : new Date();
  if (!paidAt) return NextResponse.json({ error: 'La fecha del cobro no es válida' }, { status: 400 });

  const user = await getAuthUser(req);
  try {
    const payment = await db.payment.create({
      data: {
        quotationId: id,
        kind: 'COBRO',
        amount: round2(body.amount as number),
        method: body.method as string,
        reference: typeof body.reference === 'string' && body.reference.trim() ? body.reference.trim() : null,
        note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null,
        paidAt,
        idempotencyKey: key,
        createdById: user?.id ?? null,
        createdByName: user?.name ?? null,
      },
    });
    await recordAudit({
      user,
      action: 'PAYMENT_CREATED',
      entity: 'Payment',
      entityId: payment.id,
      summary: `Cobro registrado en ${q.orderCode ?? q.folio} por $${payment.amount.toFixed(2)} (${payment.method})`,
    });
    return NextResponse.json({ payment, summary: await paymentSummary(id, orderTotal) }, { status: 201 });
  } catch (e) {
    // Dos envíos simultáneos con la misma clave: gana uno; el otro recibe ese mismo cobro
    if (key && isUniqueViolation(e)) {
      const prior = await db.payment.findUnique({ where: { idempotencyKey: key } });
      if (prior && prior.quotationId === id) {
        return NextResponse.json({ payment: prior, summary: await paymentSummary(id, orderTotal), replay: true });
      }
    }
    return NextResponse.json({ error: 'No se pudo registrar el cobro' }, { status: 500 });
  }
}
