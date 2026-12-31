import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { db } from '@/lib/db';
import { createQuotationFromInput, quotationInclude, type QuotationCreateInput } from '@/lib/server/queries';
import { round2, sanitizeNums } from '@/lib/num';
import { internalDocumentsWhere } from '@/lib/server/distributors';
import { quotationInputProblem } from '@/lib/server/quotation-input';
import { persistAppliedCutPlan } from '@/lib/server/cut-plans';
import { billableTotal, dueSchedule, summarizePayments, todayDay } from '@/lib/payments';
import { deliveryProgress, type OrderedLine } from '@/lib/deliveries';
import { buildOrderDelayQueue } from '@/lib/order-delays';
import type { QuotationOperationalSummary } from '@/lib/types';

const Q_NUM_KEYS = ['factorSnapshot', 'laborSnapshot', 'furnitureCost', 'furnitureSale', 'countertopMl', 'countertopCost', 'countertopSale', 'ivaAmount', 'totalWithIva', 'distributorFurniture', 'distributorCountertop', 'distributorIva', 'distributorTotal', 'customerSubtotal', 'customerIva', 'customerTotal', 'customerMarkup', 'cutUnitCost', 'edgeBandUnitCost', 'materialsTotal', 'servicesTotal'];
const MAQUILA_LINE_NUM_KEYS = ['edgeBandMl', 'unitSheetCost', 'unitBandCostMl'];

function orderedLinesFromLoaded(q: {
  kind: string;
  items: { furnitureId: string | null; code: string; name: string; qty: number }[];
  maquilaPieces: { name: string; qty: number; length: number; width: number; materialId: string | null; material?: { name: string } | null }[];
  maquilaLines: { materialId: string; sheetsQty: number; material?: { name: string } | null }[];
}): OrderedLine[] {
  const out = new Map<string, OrderedLine>();
  const add = (key: string, label: string, qty: number) => {
    const cur = out.get(key);
    if (cur) cur.ordered += qty;
    else out.set(key, { key, label, ordered: qty });
  };
  if (q.kind === 'MAQUILA') {
    if (q.maquilaPieces.length > 0) {
      for (const p of q.maquilaPieces) {
        add(
          `P:${p.name}|${p.length}x${p.width}|${p.materialId ?? ''}`,
          `${p.name} · ${p.length}×${p.width} mm${p.material ? ` · ${p.material.name}` : ''}`,
          p.qty
        );
      }
    } else {
      for (const l of q.maquilaLines) {
        if (l.sheetsQty > 0) add(`B:${l.materialId}`, `Tablero ${l.material?.name ?? ''}`, l.sheetsQty);
      }
    }
  } else {
    for (const it of q.items) {
      add(`M:${it.furnitureId ?? it.code}`, `${it.code} · ${it.name}`, it.qty);
    }
  }
  return [...out.values()].filter((l) => l.ordered > 0);
}

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  // Los proyectos de distribuidor entran al flujo interno cuando registran su venta
  const quotations = await db.quotation.findMany({
    where: internalDocumentsWhere,
    include: quotationInclude,
    orderBy: { createdAt: 'desc' },
  });

  const orderIds = quotations.filter((q) => q.orderCode != null).map((q) => q.id);
  const summaryById = new Map<string, QuotationOperationalSummary>();

  if (orderIds.length > 0) {
    const today = todayDay();
    const [payments, dues, deliveries, openCases, settings] = await Promise.all([
      db.payment.findMany({
        where: { quotationId: { in: orderIds } },
        select: { id: true, quotationId: true, kind: true, amount: true, paidAt: true, reversesId: true },
      }),
      db.paymentDue.findMany({
        where: { quotationId: { in: orderIds } },
        select: { id: true, quotationId: true, dueDate: true, amount: true, createdAt: true },
      }),
      db.delivery.findMany({
        where: { quotationId: { in: orderIds } },
        select: { quotationId: true, kind: true, lines: { select: { lineKey: true, label: true, qty: true } } },
      }),
      db.warrantyCase.groupBy({
        by: ['quotationId'],
        where: { quotationId: { in: orderIds }, status: { not: 'RESUELTO' } },
        _count: { _all: true },
      }),
      db.settings.findUnique({
        where: { id: 'default' },
        select: { deliveryDaysCocina: true, deliveryDaysMaquila: true },
      }),
    ]);

    const payByQ = new Map<string, typeof payments>();
    for (const p of payments) {
      const list = payByQ.get(p.quotationId) ?? [];
      list.push(p);
      payByQ.set(p.quotationId, list);
    }
    const dueByQ = new Map<string, typeof dues>();
    for (const d of dues) {
      const list = dueByQ.get(d.quotationId) ?? [];
      list.push(d);
      dueByQ.set(d.quotationId, list);
    }
    const delByQ = new Map<string, typeof deliveries>();
    for (const d of deliveries) {
      const list = delByQ.get(d.quotationId) ?? [];
      list.push(d);
      delByQ.set(d.quotationId, list);
    }
    const casesByQ = new Map<string, number>();
    for (const c of openCases) {
      casesByQ.set(c.quotationId, c._count._all);
    }

    const delayQueue = buildOrderDelayQueue(
      quotations
        .filter((q) => q.orderCode != null)
        .map((q) => ({
          id: q.id,
          folio: q.folio,
          orderCode: q.orderCode,
          kind: q.kind,
          status: q.status,
          clientName: q.clientName,
          applyDistributor: q.applyDistributor,
          source: q.source,
          totalWithIva: q.totalWithIva,
          distributorTotal: q.distributorTotal,
          estimatedDeliveryAt: q.estimatedDeliveryAt,
          productionStartedAt: q.productionStartedAt,
          createdAt: q.createdAt,
          payments: payByQ.get(q.id) ?? [],
        })),
      settings ?? undefined
    );
    const delayById = new Map(delayQueue.map((d) => [d.quotationId, d]));

    for (const q of quotations) {
      if (!q.orderCode) continue;
      const total = billableTotal(q);
      const qPayments = payByQ.get(q.id) ?? [];
      const paySum = summarizePayments(total, qPayments);
      const overdueDues =
        q.status === 'CANCELADA'
          ? []
          : dueSchedule(dueByQ.get(q.id) ?? [], paySum.collected, today).filter((d) => d.status === 'VENCIDO');
      const overdueAmount = round2(overdueDues.reduce((s, d) => s + d.outstanding, 0));
      const paymentStatus: QuotationOperationalSummary['paymentStatus'] =
        paySum.collected <= 0.005 ? 'SIN_PAGOS' : paySum.pending <= 0.005 ? 'PAGADO' : 'PARCIAL';
      const ordered = orderedLinesFromLoaded(q);
      const delProg = deliveryProgress(ordered, delByQ.get(q.id) ?? []);
      const canInstall = q.source !== 'DISTRIBUIDOR' && q.kind !== 'MAQUILA';
      const installationStatus: QuotationOperationalSummary['installationStatus'] =
        !canInstall || !q.includesInstallation
          ? 'NO_APLICA'
          : q.installationCompletedAt
            ? 'INSTALADA'
            : q.installationScheduledAt
              ? 'AGENDADA'
              : 'PENDIENTE_AGENDAR';

      const delayItem = delayById.get(q.id);
      summaryById.set(q.id, {
        paidNet: round2(paySum.collected),
        balance: q.status === 'CANCELADA' ? 0 : round2(paySum.pending),
        paymentStatus,
        overdueAmount,
        hasOverdueDue: overdueAmount > 0,
        deliveryStatus: delProg.status,
        deliveredQty: delProg.totalDelivered,
        orderedQty: delProg.totalOrdered,
        openCasesCount: casesByQ.get(q.id) ?? 0,
        installationStatus,
        installationScheduledAt: q.installationScheduledAt ? q.installationScheduledAt.toISOString() : null,
        delay: delayItem
          ? {
              state: delayItem.state,
              commitmentDate: delayItem.commitmentDate,
              commitmentIsEstimated: delayItem.commitmentIsEstimated,
              daysLate: delayItem.daysLate,
              daysRemaining: delayItem.daysRemaining,
              daysOpen: delayItem.daysOpen,
              queuePosition: delayItem.queuePosition,
              label: delayItem.label,
            }
          : null,
      });
    }
  }

  return NextResponse.json(
    quotations.map((q) => ({
      ...sanitizeNums(q as unknown as Record<string, unknown>, Q_NUM_KEYS, 2),
      client: q.client,
      items: q.items.map((it) => sanitizeNums(it as unknown as Record<string, unknown>, ['unitCost', 'unitPrice'], 2)),
      maquilaLines: q.maquilaLines.map((ln) => sanitizeNums(ln as unknown as Record<string, unknown>, MAQUILA_LINE_NUM_KEYS, 2)),
      ...(summaryById.has(q.id) ? { summary: summaryById.get(q.id) } : {}),
    }))
  );
}

export async function POST(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;
  try {
    const input = (await req.json()) as QuotationCreateInput;
    const problem = await quotationInputProblem(input);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    const actor = await getAuthUser(req);
    const quotation = await createQuotationFromInput(input, actor);
    if (quotation.kind === 'MAQUILA' && input.maquilaPieces?.length && input.cutPlanConfig) {
      await persistAppliedCutPlan(quotation.id, input.cutPlanConfig);
    }
    return NextResponse.json(quotation, { status: 201 });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: 'Error al crear la cotización' }, { status: 400 });
  }
}
