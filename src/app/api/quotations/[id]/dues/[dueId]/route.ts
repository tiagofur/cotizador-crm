/* Un vencimiento de pago: PUT lo corrige; DELETE lo quita. Es un plan, no dinero movido:
   a diferencia de un cobro, se puede editar o quitar. Ver docs/COBROS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server/auth';
import { round2 } from '@/lib/num';
import { money } from '@/lib/format';
import { billableTotal, dueInputProblem } from '@/lib/payments';
import { dueScheduleFor } from '@/lib/server/payments';
import { retryTransient, serialized } from '@/lib/server/serialize';
import { parseDeliveryDate } from '@/lib/server/queries';

type Params = { params: Promise<{ id: string; dueId: string }> };

export async function PUT(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id, dueId } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo de la solicitud inválido' }, { status: 400 });
  }
  const problem = dueInputProblem({ amount: body.amount, note: body.note });
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const dueDate = typeof body.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ? parseDeliveryDate(body.dueDate) : null;
  if (!dueDate) return NextResponse.json({ error: 'La fecha de vencimiento no es válida (aaaa-mm-dd)' }, { status: 400 });

  const result = await serialized(`dues:${id}`, () => retryTransient(() => db.$transaction(async (tx) => {
    const current = await tx.paymentDue.findFirst({ where: { id: dueId, quotationId: id }, select: { id: true } });
    if (!current) return { error: 'Vencimiento no encontrado', status: 404 } as const;
    const q = await tx.quotation.findUnique({
      where: { id },
      select: { applyDistributor: true, source: true, totalWithIva: true, distributorTotal: true, status: true },
    });
    if (!q) return { error: 'Pedido no encontrado', status: 404 } as const;
    if (q.status === 'CANCELADA') return { error: 'Un pedido cancelado no admite cambios en sus vencimientos', status: 400 } as const;
    const orderTotal = billableTotal(q);
    const others = await tx.paymentDue.findMany({ where: { quotationId: id, NOT: { id: dueId } }, select: { amount: true } });
    const scheduled = round2(others.reduce((s, d) => s + d.amount, 0));
    if (round2(scheduled + (body.amount as number)) > round2(orderTotal)) {
      return {
        error: `Los vencimientos no pueden sumar más que el total del pedido (los demás suman ${money(scheduled)} de ${money(orderTotal)})`,
        status: 400,
      } as const;
    }
    await tx.paymentDue.update({
      where: { id: dueId },
      data: { dueDate, amount: body.amount as number, note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null },
    });
    return { ok: true } as const;
  })));
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ dues: await dueScheduleFor(id) });
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id, dueId } = await params;
  const { count } = await db.paymentDue.deleteMany({ where: { id: dueId, quotationId: id } });
  if (count === 0) return NextResponse.json({ error: 'Vencimiento no encontrado' }, { status: 404 });
  return NextResponse.json({ dues: await dueScheduleFor(id) });
}
