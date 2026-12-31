/* Pedidos con importe vencido: sus vencimientos de pago que ya pasaron sin cubrirse.
   Excluye pedidos cancelados. Ver docs/COBROS.md. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server/auth';
import { round2 } from '@/lib/num';
import { dueSchedule, summarizePayments, todayDay } from '@/lib/payments';

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  const today = todayDay();
  // Solo un vencimiento con día anterior a hoy puede estar vencido: de ahí salen los pedidos a revisar
  const rows = await db.paymentDue.findMany({
    where: { dueDate: { lt: new Date(`${today}T00:00:00.000Z`) }, quotation: { status: { not: 'CANCELADA' } } },
    select: { quotationId: true },
    distinct: ['quotationId'],
  });
  const quotations = await db.quotation.findMany({
    where: { id: { in: rows.map((r) => r.quotationId) } },
    select: {
      id: true,
      folio: true,
      orderCode: true,
      source: true,
      clientId: true,
      clientName: true,
      client: { select: { name: true, company: true } },
      dues: { select: { id: true, dueDate: true, amount: true, createdAt: true } },
      payments: { select: { kind: true, amount: true } },
    },
  });
  const orders = quotations
    .map((q) => {
      const collected = summarizePayments(0, q.payments).collected;
      const overdue = dueSchedule(q.dues, collected, today).filter((d) => d.status === 'VENCIDO');
      const payerName =
        q.source === 'DISTRIBUIDOR' && q.client
          ? (q.client.company || q.client.name)
          : q.clientName;
      return {
        quotationId: q.id,
        folio: q.folio,
        orderCode: q.orderCode,
        clientId: q.clientId,
        clientName: payerName,
        overdueAmount: round2(overdue.reduce((s, d) => s + d.outstanding, 0)),
        oldestDueDate: overdue[0]?.dueDate ?? null,
        daysLate: overdue.reduce((m, d) => Math.max(m, d.daysLate), 0),
        dues: overdue.map((d) => ({ id: d.id, dueDate: d.dueDate, amount: d.amount, outstanding: d.outstanding, daysLate: d.daysLate })),
      };
    })
    .filter((o) => o.dues.length > 0)
    .sort((a, b) => b.daysLate - a.daysLate || b.overdueAmount - a.overdueAmount || a.clientName.localeCompare(b.clientName));
  return NextResponse.json({
    today,
    totalOverdue: round2(orders.reduce((s, o) => s + o.overdueAmount, 0)),
    orders,
  });
}
