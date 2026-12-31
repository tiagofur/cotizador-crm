/* Vencimientos de pago acordados de un pedido: GET lista con su estado; POST agrega uno.
   Ver docs/COBROS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { round2 } from '@/lib/num';
import { money } from '@/lib/format';
import { MAX_DUES_PER_ORDER, billableTotal, dueInputProblem } from '@/lib/payments';
import { dueScheduleFor } from '@/lib/server/payments';
import { retryTransient, serialized } from '@/lib/server/serialize';
import { parseDeliveryDate } from '@/lib/server/queries';

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const { id } = await params;
  const q = await db.quotation.findUnique({ where: { id }, select: { id: true } });
  if (!q) return NextResponse.json({ error: 'Pedido no encontrado' }, { status: 404 });
  return NextResponse.json({ dues: await dueScheduleFor(id) });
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
  const problem = dueInputProblem({ amount: body.amount, note: body.note });
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  // Solo día calendario: 'aaaa-mm-dd' (se guarda a mediodía UTC)
  const dueDate = typeof body.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ? parseDeliveryDate(body.dueDate) : null;
  if (!dueDate) return NextResponse.json({ error: 'La fecha de vencimiento no es válida (aaaa-mm-dd)' }, { status: 400 });

  const user = await getAuthUser(req);
  // Sumar lo ya programado y escribir va en fila por pedido: dos altas simultáneas no rebasan el total
  const result = await serialized(`dues:${id}`, () => retryTransient(() => db.$transaction(async (tx) => {
    const q = await tx.quotation.findUnique({
      where: { id },
      select: { orderCode: true, status: true, applyDistributor: true, source: true, totalWithIva: true, distributorTotal: true },
    });
    if (!q) return { error: 'Pedido no encontrado', status: 404 } as const;
    if (!q.orderCode) return { error: 'Solo un pedido tiene vencimientos de pago', status: 400 } as const;
    if (q.status === 'CANCELADA') return { error: 'Un pedido cancelado no admite vencimientos nuevos', status: 400 } as const;
    const orderTotal = billableTotal(q);
    const existing = await tx.paymentDue.findMany({ where: { quotationId: id }, select: { amount: true } });
    if (existing.length >= MAX_DUES_PER_ORDER) return { error: `Un pedido admite hasta ${MAX_DUES_PER_ORDER} vencimientos`, status: 400 } as const;
    const scheduled = round2(existing.reduce((s, d) => s + d.amount, 0));
    if (round2(scheduled + (body.amount as number)) > round2(orderTotal)) {
      return {
        error: `Los vencimientos no pueden sumar más que el total del pedido (ya hay ${money(scheduled)} programados de ${money(orderTotal)})`,
        status: 400,
      } as const;
    }
    const due = await tx.paymentDue.create({
      data: {
        quotationId: id,
        dueDate,
        amount: body.amount as number,
        note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null,
        createdById: user?.id ?? null,
        createdByName: user?.name ?? null,
      },
    });
    return { due } as const;
  })));
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ due: result.due, dues: await dueScheduleFor(id) }, { status: 201 });
}
