import { db } from '@/lib/db';
import { round2 } from '@/lib/num';
import { buildOrderDelayQueue, summarizeOrderDelays } from '@/lib/order-delays';
import {
  PAYMENT_METHOD_LABELS,
  billableTotal,
  buildPaymentReport,
  dueSchedule,
  summarizePayments,
  todayDay,
} from '@/lib/payments';
import { progressFor } from '@/lib/server/deliveries';
import { internalDocumentsWhere } from '@/lib/server/distributors';
import { buildXlsx, type XlsxSheet } from '@/lib/server/xlsx';
import { addDaysIso, todayIsoDate } from '@/lib/tasks';
import {
  BUSINESS_LINES,
  BUSINESS_LINE_LABELS,
  classifyBusinessLine,
  periodRange,
  type BusinessLineKey,
  type ConversionStatusRow,
  type DebtorRow,
  type ExecutiveReportDTO,
  type ReportPeriod,
} from '@/lib/reports';

function safePct(part: number, whole: number): number {
  if (!(whole > 0)) return 0;
  return round2((part / whole) * 100);
}

function docNetSubtotal(q: {
  applyDistributor: boolean;
  source: string;
  totalWithIva: number;
  distributorTotal: number;
  ivaAmount: number;
  distributorIva: number;
}): number {
  const isDist = q.applyDistributor || q.source === 'DISTRIBUIDOR';
  const gross = billableTotal(q);
  const iva = isDist ? q.distributorIva : q.ivaAmount;
  return round2(Math.max(0, gross - iva));
}

function docDirectCost(q: {
  kind: string;
  materialsTotal: number;
  furnitureCost: number;
  countertopCost: number;
}): number {
  return q.kind === 'MAQUILA'
    ? round2(q.materialsTotal)
    : round2(q.furnitureCost + q.countertopCost);
}

/**
 * Builds the 5-block executive report reusing payments, deliveries,
 * order-delays, and warranty models without duplicating business formulas.
 */
export async function buildExecutiveReport(params: {
  period: ReportPeriod;
  showCosts: boolean;
  now?: Date;
}): Promise<ExecutiveReportDTO> {
  const now = params.now ?? new Date();
  const range = periodRange(params.period, now);
  const today = todayIsoDate(now);
  const dueToday = todayDay(now);
  const upcomingHorizon = addDaysIso(today, 7);

  const createdAtFilter = range.from
    ? { createdAt: { gte: range.from, lte: range.to } }
    : { createdAt: { lte: range.to } };

  const paidAtFilter = range.from
    ? { paidAt: { gte: range.from, lte: range.to } }
    : { paidAt: { lte: range.to } };

  const resolvedAtFilter = range.from
    ? { resolvedAt: { gte: range.from, lte: range.to } }
    : { resolvedAt: { lte: range.to } };

  const consumptionUpdatedFilter = range.from
    ? { updatedAt: { gte: range.from, lte: range.to } }
    : { updatedAt: { lte: range.to } };

  const [
    settings,
    periodQuotes,
    periodPayments,
    activeOrders,
    warrantyOpenCount,
    warrantyScheduledCount,
    warrantyResolvedInPeriodCount,
    correctiveWorks,
    receivedPurchases,
    periodConsumptionLines,
  ] = await Promise.all([
    db.settings.findUnique({
      where: { id: 'default' },
      select: { deliveryDaysCocina: true, deliveryDaysMaquila: true },
    }),
    db.quotation.findMany({
      where: { ...internalDocumentsWhere, ...createdAtFilter },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        kind: true,
        source: true,
        status: true,
        applyDistributor: true,
        furnitureCost: true,
        countertopCost: true,
        materialsTotal: true,
        ivaAmount: true,
        totalWithIva: true,
        distributorIva: true,
        distributorTotal: true,
      },
    }),
    db.payment.findMany({
      where: paidAtFilter,
      include: {
        quotation: {
          select: {
            folio: true,
            orderCode: true,
            source: true,
            clientId: true,
            clientName: true,
            client: { select: { name: true, company: true } },
          },
        },
      },
    }),
    db.quotation.findMany({
      where: {
        ...internalDocumentsWhere,
        orderCode: { not: null },
        status: { not: 'CANCELADA' },
      },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        kind: true,
        source: true,
        status: true,
        applyDistributor: true,
        clientName: true,
        client: { select: { name: true, company: true } },
        totalWithIva: true,
        distributorTotal: true,
        estimatedDeliveryAt: true,
        productionStartedAt: true,
        createdAt: true,
        payments: {
          select: { id: true, kind: true, amount: true, paidAt: true, reversesId: true },
        },
        dues: {
          select: { id: true, dueDate: true, amount: true, createdAt: true },
        },
      },
    }),
    db.warrantyCase.count({ where: { status: 'ABIERTO' } }),
    db.warrantyCase.count({ where: { status: 'PROGRAMADO' } }),
    db.warrantyCase.count({ where: { status: 'RESUELTO', ...resolvedAtFilter } }),
    db.correctiveWork.findMany({
      where: { voidedAt: null, ...createdAtFilter },
      select: { internalCost: true },
    }),
    params.showCosts
      ? db.purchase.findMany({
          where: {
            status: 'RECIBIDA',
            ...(range.fromDay
              ? { receivedDate: { gte: range.fromDay, lte: range.toDay } }
              : {}),
          },
          select: { estimatedTotal: true, actualTotal: true },
        })
      : Promise.resolve([]),
    params.showCosts
      ? db.consumptionLine.findMany({
          where: consumptionUpdatedFilter,
          select: { quotationId: true, theoreticalQty: true, actualQty: true, unitCost: true },
        })
      : Promise.resolve([]),
  ]);

  /* ---------- 1. Sales by line & 2. Gross margins ---------- */
  const lineBuckets = new Map<
    BusinessLineKey,
    { ordersCount: number; salesSubtotal: number; salesWithIva: number; costTotal: number }
  >(
    BUSINESS_LINES.map((line) => [
      line,
      { ordersCount: 0, salesSubtotal: 0, salesWithIva: 0, costTotal: 0 },
    ])
  );

  const statusBuckets = new Map<string, ConversionStatusRow>();
  let convertedOrders = 0;

  for (const q of periodQuotes) {
    const gross = billableTotal(q);
    const sRow = statusBuckets.get(q.status) ?? { status: q.status, count: 0, amount: 0 };
    sRow.count += 1;
    sRow.amount = round2(sRow.amount + gross);
    statusBuckets.set(q.status, sRow);

    if (q.orderCode && q.status !== 'CANCELADA') {
      convertedOrders += 1;
      const line = classifyBusinessLine(q);
      const bucket = lineBuckets.get(line)!;
      bucket.ordersCount += 1;
      bucket.salesSubtotal = round2(bucket.salesSubtotal + docNetSubtotal(q));
      bucket.salesWithIva = round2(bucket.salesWithIva + gross);
      bucket.costTotal = round2(bucket.costTotal + docDirectCost(q));
    }
  }

  const totalOrdersCount = [...lineBuckets.values()].reduce((s, b) => s + b.ordersCount, 0);
  const totalSalesSubtotal = round2([...lineBuckets.values()].reduce((s, b) => s + b.salesSubtotal, 0));
  const totalSalesWithIva = round2([...lineBuckets.values()].reduce((s, b) => s + b.salesWithIva, 0));
  const totalCost = round2([...lineBuckets.values()].reduce((s, b) => s + b.costTotal, 0));

  const salesByLine = BUSINESS_LINES.map((line) => {
    const b = lineBuckets.get(line)!;
    return {
      line,
      label: BUSINESS_LINE_LABELS[line],
      ordersCount: b.ordersCount,
      salesSubtotal: b.salesSubtotal,
      salesWithIva: b.salesWithIva,
      sharePercent: safePct(b.salesWithIva, totalSalesWithIva),
    };
  });

  const margins = params.showCosts
    ? {
        salesSubtotal: totalSalesSubtotal,
        costTotal: totalCost,
        grossMargin: round2(totalSalesSubtotal - totalCost),
        marginPercent: safePct(totalSalesSubtotal - totalCost, totalSalesSubtotal),
        byLine: BUSINESS_LINES.map((line) => {
          const b = lineBuckets.get(line)!;
          const grossMargin = round2(b.salesSubtotal - b.costTotal);
          return {
            line,
            label: BUSINESS_LINE_LABELS[line],
            salesSubtotal: b.salesSubtotal,
            costTotal: b.costTotal,
            grossMargin,
            marginPercent: safePct(grossMargin, b.salesSubtotal),
          };
        }),
      }
    : null;

  /* ---------- 3. Conversion by status ---------- */
  const byStatus = [...statusBuckets.values()].sort((a, b) => b.count - a.count || a.status.localeCompare(b.status));
  const totalQuotations = periodQuotes.length;

  /* ---------- 4. Cashflow & live receivables ---------- */
  const paymentReport = buildPaymentReport(
    periodPayments.map((p) => {
      const payerName =
        p.quotation.source === 'DISTRIBUIDOR' && p.quotation.client
          ? p.quotation.client.company || p.quotation.client.name
          : p.quotation.clientName;
      return {
        id: p.id,
        kind: p.kind,
        amount: p.amount,
        method: p.method,
        paidAt: p.paidAt,
        reference: p.reference,
        reason: p.reason,
        quotationId: p.quotationId,
        folio: p.quotation.folio,
        orderCode: p.quotation.orderCode,
        clientId: p.quotation.clientId,
        clientName: payerName,
      };
    })
  );

  let totalReceivable = 0;
  let overdueAmount = 0;
  let overdueOrdersCount = 0;
  let upcomingDuesCount = 0;
  let upcomingDuesAmount = 0;
  let ordersInProduction = 0;
  let ordersReady = 0;
  const debtors: DebtorRow[] = [];

  for (const o of activeOrders) {
    if (o.status === 'PRODUCCION') ordersInProduction += 1;
    if (o.status === 'TERMINADO') ordersReady += 1;

    const payerName =
      o.source === 'DISTRIBUIDOR' && o.client ? o.client.company || o.client.name : o.clientName;
    const total = billableTotal(o);
    const paySum = summarizePayments(total, o.payments);
    if (paySum.pending > 0.005) {
      totalReceivable = round2(totalReceivable + paySum.pending);
    }

    let orderOverdue = 0;
    let maxDaysLate = 0;
    if (o.dues.length > 0) {
      const schedule = dueSchedule(o.dues, paySum.collected, dueToday);
      for (const d of schedule) {
        if (d.status === 'VENCIDO' && d.outstanding > 0) {
          orderOverdue = round2(orderOverdue + d.outstanding);
          if (d.daysLate > maxDaysLate) maxDaysLate = d.daysLate;
        } else if (d.status !== 'CUBIERTO' && d.outstanding > 0 && d.dueDate >= dueToday && d.dueDate <= upcomingHorizon) {
          upcomingDuesCount += 1;
          upcomingDuesAmount = round2(upcomingDuesAmount + d.outstanding);
        }
      }
      if (orderOverdue > 0) {
        overdueOrdersCount += 1;
        overdueAmount = round2(overdueAmount + orderOverdue);
      }
    }

    if (paySum.pending > 0.005) {
      debtors.push({
        quotationId: o.id,
        folio: o.folio,
        orderCode: o.orderCode,
        clientName: payerName,
        total: paySum.total,
        collected: paySum.collected,
        pending: paySum.pending,
        overdueAmount: orderOverdue,
        daysLate: maxDaysLate,
      });
    }
  }

  debtors.sort((a, b) => b.overdueAmount - a.overdueAmount || b.pending - a.pending);

  /* ---------- 5. Operations: delays, partial deliveries & warranty ---------- */
  const delayQueue = buildOrderDelayQueue(
    activeOrders.map((o) => ({
      id: o.id,
      folio: o.folio,
      orderCode: o.orderCode,
      kind: o.kind,
      status: o.status,
      clientName:
        o.source === 'DISTRIBUIDOR' && o.client ? o.client.company || o.client.name : o.clientName,
      applyDistributor: o.applyDistributor,
      source: o.source,
      totalWithIva: o.totalWithIva,
      distributorTotal: o.distributorTotal,
      estimatedDeliveryAt: o.estimatedDeliveryAt,
      productionStartedAt: o.productionStartedAt,
      createdAt: o.createdAt,
      payments: o.payments,
    })),
    settings ?? {},
    now
  );
  const delaySummary = summarizeOrderDelays(delayQueue);

  let partialDeliveriesCount = 0;
  let pendingDeliveryUnits = 0;
  const openForDelivery = activeOrders.filter((o) => o.status === 'PRODUCCION' || o.status === 'TERMINADO');
  const progresses = await Promise.all(openForDelivery.map((o) => progressFor(o.id)));
  for (const pr of progresses) {
    if (pr.status === 'PARCIAL') {
      partialDeliveriesCount += 1;
    }
    pendingDeliveryUnits += pr.totalPending;
  }

  const correctiveInternalCost = params.showCosts
    ? round2(correctiveWorks.reduce((s, w) => s + (w.internalCost ?? 0), 0))
    : null;

  let costVariance: ExecutiveReportDTO['costVariance'] = null;
  if (params.showCosts) {
    const purchasesEstimatedTotal = round2(
      receivedPurchases.reduce((s, p) => s + p.estimatedTotal, 0)
    );
    const purchasesActualTotal = round2(
      receivedPurchases.reduce((s, p) => s + (p.actualTotal ?? p.estimatedTotal), 0)
    );
    const purchasesVariance = round2(purchasesActualTotal - purchasesEstimatedTotal);
    const purchasesVariancePercent =
      purchasesEstimatedTotal > 0 ? round2((purchasesVariance / purchasesEstimatedTotal) * 100) : 0;

    const orderIds = new Set<string>();
    let consumptionTheoreticalCost = 0;
    let consumptionActualCost = 0;
    for (const cl of periodConsumptionLines) {
      orderIds.add(cl.quotationId);
      consumptionTheoreticalCost += cl.theoreticalQty * cl.unitCost;
      consumptionActualCost += cl.actualQty * cl.unitCost;
    }
    consumptionTheoreticalCost = round2(consumptionTheoreticalCost);
    consumptionActualCost = round2(consumptionActualCost);
    const consumptionVariance = round2(consumptionActualCost - consumptionTheoreticalCost);
    const consumptionVariancePercent =
      consumptionTheoreticalCost > 0
        ? round2((consumptionVariance / consumptionTheoreticalCost) * 100)
        : 0;

    costVariance = {
      purchasesCount: receivedPurchases.length,
      purchasesEstimatedTotal,
      purchasesActualTotal,
      purchasesVariance,
      purchasesVariancePercent,
      consumptionOrdersCount: orderIds.size,
      consumptionTheoreticalCost,
      consumptionActualCost,
      consumptionVariance,
      consumptionVariancePercent,
    };
  }

  return {
    period: params.period,
    periodLabel: range.label,
    fromDay: range.fromDay,
    toDay: range.toDay,
    generatedAt: now.toISOString(),
    showCosts: params.showCosts,
    sales: {
      ordersCount: totalOrdersCount,
      salesSubtotal: totalSalesSubtotal,
      salesWithIva: totalSalesWithIva,
      byLine: salesByLine,
    },
    margins,
    costVariance,
    conversion: {
      totalQuotations,
      convertedOrders,
      conversionRate: safePct(convertedOrders, totalQuotations),
      byStatus,
    },
    receivables: {
      periodCashflow: {
        totals: paymentReport.totals,
        byMethod: paymentReport.byMethod,
      },
      totalReceivable,
      overdueAmount,
      overdueOrdersCount,
      upcomingDuesCount,
      upcomingDuesAmount,
      topDebtors: debtors.slice(0, 15),
    },
    operations: {
      ordersInProduction,
      ordersReady,
      delayedOrdersCount: delaySummary.overdueCount,
      dueSoonOrdersCount: delaySummary.dueSoonCount,
      onTimeOrdersCount: delaySummary.onTimeCount,
      partialDeliveriesCount,
      pendingDeliveryUnits,
      warrantyOpenCount,
      warrantyScheduledCount,
      warrantyResolvedInPeriodCount,
      correctiveWorksCount: correctiveWorks.length,
      correctiveInternalCost,
      delayedOrders: delayQueue.filter((d) => d.state === 'ATRASADO' || d.state === 'POR_VENCER').slice(0, 20),
    },
  };
}

/** Exports the executive report as a multi-sheet .xlsx buffer using fflate. */
export function exportExecutiveReportXlsx(report: ExecutiveReportDTO): Uint8Array {
  const resumenRows: (string | number | null)[][] = [
    ['REPORTE EJECUTIVO — NAHÚ COCINAS'],
    ['Periodo', report.periodLabel],
    ['Rango', `${report.fromDay ?? 'Inicio'} a ${report.toDay}`],
    ['Generado', report.generatedAt.slice(0, 19).replace('T', ' ')],
    [],
    ['INDICADOR', 'VALOR'],
    ['Pedidos en periodo', report.sales.ordersCount],
    ['Ventas netas (sin IVA)', report.sales.salesSubtotal],
    ['Ventas totales (con IVA)', report.sales.salesWithIva],
    ...(report.margins
      ? [
          ['Costo directo', report.margins.costTotal],
          ['Margen bruto', report.margins.grossMargin],
          ['Margen %', report.margins.marginPercent],
        ]
      : []),
    ...(report.costVariance
      ? [
          ['Compras recibidas', report.costVariance.purchasesCount],
          ['Compras estimado', report.costVariance.purchasesEstimatedTotal],
          ['Compras real', report.costVariance.purchasesActualTotal],
          ['Desviación compras', report.costVariance.purchasesVariance],
          ['Consumo teórico taller', report.costVariance.consumptionTheoreticalCost],
          ['Consumo real taller', report.costVariance.consumptionActualCost],
          ['Desviación consumo taller', report.costVariance.consumptionVariance],
        ]
      : []),
    ['Cotizaciones en periodo', report.conversion.totalQuotations],
    ['Convertidas a pedido', report.conversion.convertedOrders],
    ['Tasa de conversión %', report.conversion.conversionRate],
    ['Cobrado neto (periodo)', report.receivables.periodCashflow.totals.net],
    ['Cartera por cobrar (viva)', report.receivables.totalReceivable],
    ['Monto vencido (vivo)', report.receivables.overdueAmount],
    ['Pedidos atrasados', report.operations.delayedOrdersCount],
    ['Entregas parciales pendientes', report.operations.partialDeliveriesCount],
    ['Unidades por entregar', report.operations.pendingDeliveryUnits],
    ['Posventa abierta', report.operations.warrantyOpenCount],
    ...(report.operations.correctiveInternalCost !== null
      ? [['Costo interno correctivo', report.operations.correctiveInternalCost]]
      : []),
  ];

  const ventasHeaders = report.showCosts
    ? ['Línea', 'Pedidos', 'Venta sin IVA', 'Venta con IVA', '% Participación', 'Costo directo', 'Margen bruto', 'Margen %']
    : ['Línea', 'Pedidos', 'Venta sin IVA', 'Venta con IVA', '% Participación'];

  const ventasRows: (string | number | null)[][] = [ventasHeaders];
  for (const l of report.sales.byLine) {
    if (report.showCosts && report.margins) {
      const m = report.margins.byLine.find((x) => x.line === l.line);
      ventasRows.push([
        l.label,
        l.ordersCount,
        l.salesSubtotal,
        l.salesWithIva,
        l.sharePercent,
        m?.costTotal ?? 0,
        m?.grossMargin ?? 0,
        m?.marginPercent ?? 0,
      ]);
    } else {
      ventasRows.push([l.label, l.ordersCount, l.salesSubtotal, l.salesWithIva, l.sharePercent]);
    }
  }
  ventasRows.push(
    report.showCosts && report.margins
      ? [
          'TOTAL',
          report.sales.ordersCount,
          report.sales.salesSubtotal,
          report.sales.salesWithIva,
          100,
          report.margins.costTotal,
          report.margins.grossMargin,
          report.margins.marginPercent,
        ]
      : ['TOTAL', report.sales.ordersCount, report.sales.salesSubtotal, report.sales.salesWithIva, 100]
  );

  const conversionRows: (string | number | null)[][] = [
    ['Estado', 'Documentos', 'Monto'],
    ...report.conversion.byStatus.map((r) => [r.status, r.count, r.amount]),
    ['TOTAL', report.conversion.totalQuotations, report.conversion.byStatus.reduce((s, r) => s + r.amount, 0)],
  ];

  const carteraRows: (string | number | null)[][] = [
    ['FLUJO DEL PERIODO POR MEDIO'],
    ['Medio', 'Cobrado', 'Revertido', 'Neto', 'Movimientos'],
    ...report.receivables.periodCashflow.byMethod.map((m) => [
      PAYMENT_METHOD_LABELS[m.method],
      m.collected,
      m.reversed,
      m.net,
      m.count,
    ]),
    [],
    ['PRINCIPALES DEUDORES (CARTERA VIVA)'],
    ['Pedido', 'Folio', 'Cliente', 'Total', 'Cobrado', 'Pendiente', 'Vencido', 'Días atraso'],
    ...report.receivables.topDebtors.map((d) => [
      d.orderCode ?? '',
      d.folio,
      d.clientName,
      d.total,
      d.collected,
      d.pending,
      d.overdueAmount,
      d.daysLate,
    ]),
  ];

  const operacionRows: (string | number | null)[][] = [
    ['RESUMEN OPERATIVO'],
    ['En producción', report.operations.ordersInProduction],
    ['Terminados (por entregar)', report.operations.ordersReady],
    ['Atrasados', report.operations.delayedOrdersCount],
    ['Por vencer (<3 días)', report.operations.dueSoonOrdersCount],
    ['En tiempo', report.operations.onTimeOrdersCount],
    ['Entregas parciales', report.operations.partialDeliveriesCount],
    ['Unidades por entregar', report.operations.pendingDeliveryUnits],
    ['Posventa abierta', report.operations.warrantyOpenCount],
    ['Posventa programada', report.operations.warrantyScheduledCount],
    ['Posventa resuelta (periodo)', report.operations.warrantyResolvedInPeriodCount],
    ['Trabajos correctivos (periodo)', report.operations.correctiveWorksCount],
    ...(report.operations.correctiveInternalCost !== null
      ? [['Costo interno correctivo', report.operations.correctiveInternalCost]]
      : []),
    [],
    ['PEDIDOS ATRASADOS O POR VENCER'],
    ['Posición FIFO', 'Pedido', 'Cliente', 'Estado', 'Días atraso', 'Días restantes', 'Saldo', 'Situación'],
    ...report.operations.delayedOrders.map((o) => [
      o.queuePosition,
      o.orderCode,
      o.clientName,
      o.status,
      o.daysLate,
      o.daysRemaining,
      o.balance,
      o.label,
    ]),
  ];

  const sheets: XlsxSheet[] = [
    { name: 'RESUMEN', rows: resumenRows, widths: [32, 20], headerStyle: 'default' },
    {
      name: 'VENTAS_LINEA',
      rows: ventasRows,
      widths: report.showCosts ? [28, 10, 14, 14, 14, 14, 14, 12] : [28, 10, 14, 14, 14],
      freezeHeader: true,
      headerStyle: 'default',
    },
    { name: 'CONVERSION', rows: conversionRows, widths: [18, 14, 16], freezeHeader: true, headerStyle: 'default' },
    { name: 'CARTERA', rows: carteraRows, widths: [16, 16, 28, 14, 14, 14, 14, 12], headerStyle: 'default' },
    { name: 'OPERACION', rows: operacionRows, widths: [14, 16, 26, 14, 12, 14, 14, 18], headerStyle: 'default' },
  ];

  return buildXlsx(sheets);
}
