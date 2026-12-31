import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { getAuditAlerts, getSettings } from '@/lib/server/queries';
import { internalDocumentsWhere } from '@/lib/server/distributors';
import { round2 } from '@/lib/num';
import { billableTotal, dueSchedule, summarizePayments, todayDay } from '@/lib/payments';
import { isDeliveryOverdue } from '@/lib/quotation-status';
import { buildOrderDelayQueue, summarizeOrderDelays } from '@/lib/order-delays';

const MONTH_LABELS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;

  const now = new Date();
  const today = todayDay();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  const sixMonthsStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1, 0, 0, 0));

  const [
    furnitureCount,
    piecesCount,
    materialsCount,
    hardwareCount,
    quotationsCount,
    alerts,
    settings,
    activeOrders,
    recentPayments,
    openCasesCount,
    scheduledCasesCount,
    pendingSolicitudesCount,
    pendingApprovalsCount,
  ] = await Promise.all([
    db.furniture.count(),
    db.piece.count(),
    db.material.count({ where: { active: true } }),
    db.hardware.count({ where: { active: true } }),
    // Los borradores del portal de distribuidores no cuentan como cotizaciones de la fábrica
    db.quotation.count({ where: internalDocumentsWhere }),
    getAuditAlerts(),
    getSettings(),
    db.quotation.findMany({
      where: { ...internalDocumentsWhere, orderCode: { not: null }, status: { not: 'CANCELADA' } },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        kind: true,
        source: true,
        status: true,
        applyDistributor: true,
        totalWithIva: true,
        distributorTotal: true,
        estimatedDeliveryAt: true,
        productionStartedAt: true,
        clientName: true,
        client: { select: { name: true, company: true } },
        createdAt: true,
        payments: { select: { id: true, kind: true, amount: true, paidAt: true, reversesId: true } },
        dues: { select: { id: true, dueDate: true, amount: true, createdAt: true } },
      },
    }),
    db.payment.findMany({
      where: { paidAt: { gte: sixMonthsStart } },
      select: { kind: true, amount: true, paidAt: true },
    }),
    db.warrantyCase.count({ where: { status: { not: 'RESUELTO' } } }),
    db.warrantyCase.count({ where: { status: 'PROGRAMADO' } }),
    db.quotation.count({ where: { ...internalDocumentsWhere, status: 'SOLICITUD' } }),
    db.quotation.count({ where: { ...internalDocumentsWhere, status: 'POR_APROBAR' } }),
  ]);

  // Cobrado este mes
  const collectedThisMonth = round2(
    recentPayments.reduce((sum, p) => {
      if (p.paidAt < monthStart || p.paidAt > monthEnd) return sum;
      return sum + (p.kind === 'REVERSA' ? -p.amount : p.amount);
    }, 0)
  );

  // Saldos, vencidos y entregas próximas
  let totalReceivable = 0;
  let ordersInProduction = 0;
  let ordersReady = 0;
  let overdueDeliveriesCount = 0;

  const overdueOrders: {
    quotationId: string;
    folio: string;
    orderCode: string | null;
    clientName: string;
    overdueAmount: number;
    daysLate: number;
  }[] = [];

  const upcomingDeliveriesRaw: {
    quotationId: string;
    folio: string;
    orderCode: string | null;
    clientName: string;
    status: string;
    estimatedDeliveryAt: string;
    overdue: boolean;
  }[] = [];

  for (const o of activeOrders) {
    const payerName =
      o.source === 'DISTRIBUIDOR' && o.client ? (o.client.company || o.client.name) : o.clientName;
    const total = billableTotal(o);
    const paySum = summarizePayments(total, o.payments);
    if (paySum.pending > 0.005) totalReceivable += paySum.pending;

    if (o.dues.length > 0) {
      const overdue = dueSchedule(o.dues, paySum.collected, today).filter((d) => d.status === 'VENCIDO');
      if (overdue.length > 0) {
        overdueOrders.push({
          quotationId: o.id,
          folio: o.folio,
          orderCode: o.orderCode,
          clientName: payerName,
          overdueAmount: round2(overdue.reduce((s, d) => s + d.outstanding, 0)),
          daysLate: overdue.reduce((m, d) => Math.max(m, d.daysLate), 0),
        });
      }
    }

    if (o.status === 'PRODUCCION') ordersInProduction++;
    if (o.status === 'TERMINADO') ordersReady++;

    const overdueDel = isDeliveryOverdue(o.estimatedDeliveryAt ? o.estimatedDeliveryAt.toISOString() : null, o.status);
    if (overdueDel) overdueDeliveriesCount++;

    if ((o.status === 'PRODUCCION' || o.status === 'TERMINADO') && o.estimatedDeliveryAt) {
      upcomingDeliveriesRaw.push({
        quotationId: o.id,
        folio: o.folio,
        orderCode: o.orderCode,
        clientName: payerName,
        status: o.status,
        estimatedDeliveryAt: o.estimatedDeliveryAt.toISOString(),
        overdue: overdueDel,
      });
    }
  }

  overdueOrders.sort((a, b) => b.daysLate - a.daysLate || b.overdueAmount - a.overdueAmount);
  const overduePaymentsTotal = round2(overdueOrders.reduce((s, o) => s + o.overdueAmount, 0));

  upcomingDeliveriesRaw.sort(
    (a, b) => new Date(a.estimatedDeliveryAt).getTime() - new Date(b.estimatedDeliveryAt).getTime()
  );

  // Serie mensual últimos 6 meses: ventas (pedidos creados) vs cobros (fecha real del pago)
  const monthBuckets: { key: string; month: string; ventas: number; cobros: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    monthBuckets.push({ key, month: MONTH_LABELS[d.getUTCMonth()], ventas: 0, cobros: 0 });
  }
  const bucketMap = new Map(monthBuckets.map((b) => [b.key, b]));

  for (const o of activeOrders) {
    const key = `${o.createdAt.getUTCFullYear()}-${String(o.createdAt.getUTCMonth() + 1).padStart(2, '0')}`;
    const bucket = bucketMap.get(key);
    if (bucket) bucket.ventas = round2(bucket.ventas + billableTotal(o));
  }
  for (const p of recentPayments) {
    const key = `${p.paidAt.getUTCFullYear()}-${String(p.paidAt.getUTCMonth() + 1).padStart(2, '0')}`;
    const bucket = bucketMap.get(key);
    if (bucket) {
      const signed = p.kind === 'REVERSA' ? -p.amount : p.amount;
      bucket.cobros = round2(bucket.cobros + signed);
    }
  }

  const delayQueue = buildOrderDelayQueue(
    activeOrders.map((o) => ({
      id: o.id,
      folio: o.folio,
      orderCode: o.orderCode,
      kind: o.kind,
      status: o.status,
      clientName:
        o.source === 'DISTRIBUIDOR' && o.client ? (o.client.company || o.client.name) : o.clientName,
      applyDistributor: o.applyDistributor,
      source: o.source,
      totalWithIva: o.totalWithIva,
      distributorTotal: o.distributorTotal,
      estimatedDeliveryAt: o.estimatedDeliveryAt,
      productionStartedAt: o.productionStartedAt,
      createdAt: o.createdAt,
      payments: o.payments,
    })),
    settings,
    now
  );
  const delaySummary = summarizeOrderDelays(delayQueue);
  overdueDeliveriesCount = delaySummary.overdueCount;

  return NextResponse.json({
    furnitureCount,
    piecesCount,
    materialsCount,
    hardwareCount,
    quotationsCount,
    alerts,
    settings,
    operations: {
      collectedThisMonth,
      totalReceivable: round2(totalReceivable),
      overduePaymentsTotal,
      overdueOrdersCount: overdueOrders.length,
      overdueOrdersTop: overdueOrders.slice(0, 5),
      ordersInProduction,
      ordersReady,
      overdueDeliveriesCount,
      upcomingDeliveries: upcomingDeliveriesRaw.slice(0, 5),
      orderDelays: {
        totalOpen: delaySummary.totalOpen,
        overdueCount: delaySummary.overdueCount,
        dueSoonCount: delaySummary.dueSoonCount,
        onTimeCount: delaySummary.onTimeCount,
        top: delaySummary.urgent.slice(0, 8),
      },
      openCasesCount,
      scheduledCasesCount,
      pendingSolicitudesCount,
      pendingApprovalsCount,
      monthlySeries: monthBuckets.map(({ month, ventas, cobros }) => ({ month, ventas, cobros })),
    },
  });
}
