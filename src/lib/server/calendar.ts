import { db } from '@/lib/db';
import { money } from '@/lib/format';
import { commitmentDateFor } from '@/lib/order-delays';
import { internalDocumentsWhere } from '@/lib/server/distributors';
import { dueScheduleFor } from '@/lib/server/payments';
import { dateToIsoDay, todayIsoDate } from '@/lib/tasks';
import type { CalendarEventDTO, CalendarResponseDTO } from '@/lib/calendar-events';

export interface CalendarActor {
  id: string;
  role: string;
}

export async function getCalendarData(params: {
  user: CalendarActor;
  from: string;
  to: string;
  now?: Date;
}): Promise<CalendarResponseDTO> {
  const now = params.now ?? new Date();
  const today = todayIsoDate(now);
  const { user, from, to } = params;

  const taskWhere =
    user.role === 'ADMIN'
      ? { status: { in: ['PENDIENTE', 'EN_PROGRESO'] }, dueDate: { not: null } }
      : {
          status: { in: ['PENDIENTE', 'EN_PROGRESO'] },
          dueDate: { not: null },
          OR: [{ assigneeId: user.id }, { createdById: user.id }],
        };

  const [
    settings,
    followUpClients,
    tasks,
    expiringQuotes,
    enteredOrders,
    openOrders,
    dueQuotations,
    payments,
    deliveries,
    warrantyCases,
    measurements,
    installations,
    purchases,
  ] = await Promise.all([
    db.settings.findUnique({
      where: { id: 'default' },
      select: { deliveryDaysCocina: true, deliveryDaysMaquila: true },
    }),
    db.client.findMany({
      where: {
        stage: { not: 'PERDIDO' },
        nextFollowUpAt: { not: null },
      },
      select: {
        id: true,
        name: true,
        company: true,
        phone: true,
        stage: true,
        nextFollowUpAt: true,
      },
    }),
    db.task.findMany({
      where: taskWhere,
      select: {
        id: true,
        title: true,
        type: true,
        priority: true,
        status: true,
        dueDate: true,
        dueTime: true,
        autoKey: true,
        assigneeId: true,
        assigneeName: true,
        clientId: true,
        client: { select: { name: true, company: true } },
        quotationId: true,
        quotation: { select: { folio: true, orderCode: true } },
      },
    }),
    db.quotation.findMany({
      where: {
        status: 'ENVIADA',
        source: { not: 'DISTRIBUIDOR' },
        validUntil: { not: null },
      },
      select: {
        id: true,
        folio: true,
        clientId: true,
        clientName: true,
        validUntil: true,
        totalWithIva: true,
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
        title: true,
        status: true,
        clientId: true,
        clientName: true,
        productionStartedAt: true,
        createdAt: true,
        statusLogs: {
          where: { toStatus: 'PRODUCCION' },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { createdAt: true },
        },
      },
    }),
    db.quotation.findMany({
      where: {
        ...internalDocumentsWhere,
        orderCode: { not: null },
        status: { in: ['PRODUCCION', 'TERMINADO'] },
      },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        kind: true,
        status: true,
        source: true,
        applyDistributor: true,
        clientId: true,
        clientName: true,
        title: true,
        totalWithIva: true,
        distributorTotal: true,
        estimatedDeliveryAt: true,
        productionStartedAt: true,
        createdAt: true,
        payments: {
          select: { id: true, kind: true, amount: true, paidAt: true, reversesId: true },
        },
      },
    }),
    db.quotation.findMany({
      where: {
        ...internalDocumentsWhere,
        status: { not: 'CANCELADA' },
        dues: { some: {} },
      },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        clientId: true,
        clientName: true,
      },
    }),
    db.payment.findMany({
      where: {
        kind: 'COBRO',
        reversal: null,
        quotation: { ...internalDocumentsWhere },
      },
      select: {
        id: true,
        amount: true,
        method: true,
        paidAt: true,
        reference: true,
        quotationId: true,
        quotation: {
          select: {
            folio: true,
            orderCode: true,
            clientId: true,
            clientName: true,
          },
        },
      },
    }),
    db.delivery.findMany({
      where: {
        kind: 'ENTREGA',
        adjustment: null,
        quotation: { ...internalDocumentsWhere },
      },
      select: {
        id: true,
        deliveredAt: true,
        mode: true,
        receiverName: true,
        installation: true,
        quotationId: true,
        quotation: {
          select: {
            folio: true,
            orderCode: true,
            clientId: true,
            clientName: true,
          },
        },
      },
    }),
    db.warrantyCase.findMany({
      where: { scheduledFor: { not: null } },
      select: {
        id: true,
        number: true,
        lineLabel: true,
        qty: true,
        status: true,
        scheduledFor: true,
        scheduleNote: true,
        quotationId: true,
        quotation: {
          select: {
            folio: true,
            orderCode: true,
            clientId: true,
            clientName: true,
          },
        },
      },
    }),
    db.measurement.findMany({
      where: {
        scheduledDate: { not: null },
        status: { not: 'CANCELADA' },
      },
      select: {
        id: true,
        clientId: true,
        title: true,
        address: true,
        scheduledDate: true,
        scheduledTime: true,
        assigneeName: true,
        status: true,
        client: { select: { name: true, company: true } },
      },
    }),
    db.installation.findMany({
      where: {
        scheduledDate: { not: null },
        status: { not: 'CANCELADA' },
      },
      select: {
        id: true,
        quotationId: true,
        scheduledDate: true,
        scheduledTime: true,
        crew: true,
        status: true,
        quotation: {
          select: {
            folio: true,
            orderCode: true,
            clientId: true,
            clientName: true,
          },
        },
      },
    }),
    user.role === 'ADMIN'
      ? db.purchase.findMany({
          where: { status: { not: 'CANCELADA' } },
          select: {
            id: true,
            folio: true,
            status: true,
            orderedDate: true,
            expectedDate: true,
            receivedDate: true,
            estimatedTotal: true,
            actualTotal: true,
            quotationId: true,
            supplier: { select: { name: true } },
            quotation: { select: { folio: true, orderCode: true } },
          },
        })
      : Promise.resolve([]),
  ]);

  const allEvents: CalendarEventDTO[] = [];
  const followUpDayKeys = new Set<string>();

  // 1. SEGUIMIENTO: active CRM clients with nextFollowUpAt
  for (const c of followUpClients) {
    if (!c.nextFollowUpAt) continue;
    const date = dateToIsoDay(c.nextFollowUpAt);
    followUpDayKeys.add(`${c.id}:${date}`);
    allEvents.push({
      id: `seg-${c.id}`,
      kind: 'SEGUIMIENTO',
      date,
      time: null,
      title: c.name,
      subtitle: [c.company, c.phone].filter(Boolean).join(' · ') || 'Seguimiento comercial',
      meta: c.stage,
      overdue: date < today,
      completed: false,
      assigneeId: null,
      assigneeName: null,
      taskId: null,
      clientId: c.id,
      quotationId: null,
      quotationCode: null,
      caseId: null,
    });
  }

  // 2. TAREA: open tasks with dueDate (avoid duplicating auto:followup on same client+day)
  for (const t of tasks) {
    if (!t.dueDate) continue;
    if (
      t.autoKey &&
      t.autoKey.startsWith('auto:followup:') &&
      t.clientId &&
      followUpDayKeys.has(`${t.clientId}:${t.dueDate}`)
    ) {
      continue;
    }
    const quotationCode = t.quotation?.orderCode ?? t.quotation?.folio ?? null;
    allEvents.push({
      id: `task-${t.id}`,
      kind: 'TAREA',
      date: t.dueDate,
      time: t.dueTime ?? null,
      title: t.title,
      subtitle:
        [
          t.client?.company || t.client?.name || null,
          quotationCode,
          t.assigneeName ? `Resp: ${t.assigneeName}` : null,
        ]
          .filter(Boolean)
          .join(' · ') || t.type,
      meta: t.priority,
      overdue: t.dueDate < today,
      completed: false,
      assigneeId: t.assigneeId,
      assigneeName: t.assigneeName,
      taskId: t.id,
      clientId: t.clientId,
      quotationId: t.quotationId,
      quotationCode,
      caseId: null,
    });
  }

  // 3. COTIZACION_VENCE: ENVIADA quotations with validUntil
  for (const q of expiringQuotes) {
    if (!q.validUntil) continue;
    const date = dateToIsoDay(q.validUntil);
    allEvents.push({
      id: `qexp-${q.id}`,
      kind: 'COTIZACION_VENCE',
      date,
      time: null,
      title: `${q.folio} · ${q.clientName}`,
      subtitle: `Vigencia de cotización (${money(q.totalWithIva)})`,
      meta: money(q.totalWithIva),
      overdue: date < today,
      completed: false,
      assigneeId: null,
      assigneeName: null,
      taskId: null,
      clientId: q.clientId,
      quotationId: q.id,
      quotationCode: q.folio,
      caseId: null,
    });
  }

  // 4. PEDIDO_ENTRADA: order intake date (productionStartedAt, statusLog, or createdAt)
  for (const q of enteredOrders) {
    if (!q.orderCode) continue;
    const anchor = q.productionStartedAt ?? q.statusLogs[0]?.createdAt ?? q.createdAt;
    const date = dateToIsoDay(anchor);
    allEvents.push({
      id: `ped-in-${q.id}`,
      kind: 'PEDIDO_ENTRADA',
      date,
      time: null,
      title: `${q.orderCode} · ${q.clientName}`,
      subtitle: q.title ? `Entrada de pedido · ${q.title}` : 'Entrada de pedido',
      meta: q.status,
      overdue: false,
      completed: q.status === 'ENTREGADA',
      assigneeId: null,
      assigneeName: null,
      taskId: null,
      clientId: q.clientId,
      quotationId: q.id,
      quotationCode: q.orderCode,
      caseId: null,
    });
  }

  // 5. ENTREGA_COMPROMISO: commitment date calculated by order-delays.ts
  for (const q of openOrders) {
    if (!q.orderCode) continue;
    const commitment = commitmentDateFor(q, settings ?? {});
    const date = dateToIsoDay(commitment.date);
    allEvents.push({
      id: `ent-due-${q.id}`,
      kind: 'ENTREGA_COMPROMISO',
      date,
      time: null,
      title: `${q.orderCode} · ${q.clientName}`,
      subtitle: commitment.isEstimated
        ? 'Entrega compromiso estimada por plazo'
        : 'Entrega compromiso pactada',
      meta: q.status === 'TERMINADO' ? 'Terminado' : 'En producción',
      overdue: date < today,
      completed: false,
      assigneeId: null,
      assigneeName: null,
      taskId: null,
      clientId: q.clientId,
      quotationId: q.id,
      quotationCode: q.orderCode,
      caseId: null,
    });
  }

  // 6. VENCIMIENTO_PAGO: unpaid PaymentDue entries via dueScheduleFor
  for (const q of dueQuotations) {
    const schedule = await dueScheduleFor(q.id, today);
    const code = q.orderCode ?? q.folio;
    for (const entry of schedule) {
      if (entry.status === 'CUBIERTO' || entry.outstanding <= 0) continue;
      allEvents.push({
        id: `due-${entry.id}`,
        kind: 'VENCIMIENTO_PAGO',
        date: entry.dueDate,
        time: null,
        title: `${code} · ${q.clientName}`,
        subtitle: `Saldo vencimiento: ${money(entry.outstanding)}${entry.note ? ` · ${entry.note}` : ''}`,
        meta: money(entry.outstanding),
        overdue: entry.dueDate < today,
        completed: false,
        assigneeId: null,
        assigneeName: null,
        taskId: null,
        clientId: q.clientId,
        quotationId: q.id,
        quotationCode: code,
        caseId: null,
      });
    }
  }

  // 7. PAGO: active COBRO payments (excluding reversed)
  for (const p of payments) {
    const date = dateToIsoDay(p.paidAt);
    const code = p.quotation.orderCode ?? p.quotation.folio;
    allEvents.push({
      id: `pay-${p.id}`,
      kind: 'PAGO',
      date,
      time: null,
      title: `${code} · ${p.quotation.clientName}`,
      subtitle: `Cobro (${p.method})${p.reference ? ` · Ref: ${p.reference}` : ''}`,
      meta: money(p.amount),
      overdue: false,
      completed: true,
      assigneeId: null,
      assigneeName: null,
      taskId: null,
      clientId: p.quotation.clientId,
      quotationId: p.quotationId,
      quotationCode: code,
      caseId: null,
    });
  }

  // 8. ENTREGA_REALIZADA: active ENTREGA deliveries (excluding adjusted)
  for (const d of deliveries) {
    const date = dateToIsoDay(d.deliveredAt);
    const code = d.quotation.orderCode ?? d.quotation.folio;
    allEvents.push({
      id: `del-${d.id}`,
      kind: 'ENTREGA_REALIZADA',
      date,
      time: null,
      title: `${code} · ${d.quotation.clientName}`,
      subtitle: `Entrega ${d.mode}${d.receiverName ? ` · recibió ${d.receiverName}` : ''}${d.installation ? ' (con instalación)' : ''}`,
      meta: 'Entregado',
      overdue: false,
      completed: true,
      assigneeId: null,
      assigneeName: null,
      taskId: null,
      clientId: d.quotation.clientId,
      quotationId: d.quotationId,
      quotationCode: code,
      caseId: null,
    });
  }

  // 9. POSVENTA: scheduled WarrantyCase appointments
  for (const wc of warrantyCases) {
    if (!wc.scheduledFor) continue;
    const date = dateToIsoDay(wc.scheduledFor);
    const code = wc.quotation.orderCode ?? wc.quotation.folio;
    const isResolved = wc.status === 'RESUELTO';
    allEvents.push({
      id: `pos-${wc.id}`,
      kind: 'POSVENTA',
      date,
      time: null,
      title: `Caso ${code}-P${wc.number} · ${wc.quotation.clientName}`,
      subtitle: `${wc.qty} × ${wc.lineLabel}${wc.scheduleNote ? ` — ${wc.scheduleNote}` : ''}`,
      meta: wc.status,
      overdue: !isResolved && date < today,
      completed: isResolved,
      assigneeId: null,
      assigneeName: null,
      taskId: null,
      clientId: wc.quotation.clientId,
      quotationId: wc.quotationId,
      quotationCode: code,
      caseId: wc.id,
    });
  }

  // 10. LEVANTAMIENTO: scheduled Measurement site visits
  for (const m of measurements) {
    if (!m.scheduledDate) continue;
    const done = m.status === 'REALIZADA';
    allEvents.push({
      id: `med-${m.id}`,
      kind: 'LEVANTAMIENTO',
      date: m.scheduledDate,
      time: m.scheduledTime ?? null,
      title: m.title,
      subtitle: [m.client.company || m.client.name, m.address, m.assigneeName ? `Resp: ${m.assigneeName}` : null]
        .filter(Boolean)
        .join(' · '),
      meta: done ? 'Realizada' : 'Programada',
      overdue: !done && m.scheduledDate < today,
      completed: done,
      assigneeId: null,
      assigneeName: m.assigneeName,
      taskId: null,
      clientId: m.clientId,
      quotationId: null,
      quotationCode: null,
      caseId: null,
    });
  }

  // 11. INSTALACION: scheduled kitchen installations
  for (const inst of installations) {
    if (!inst.scheduledDate) continue;
    const done = inst.status === 'COMPLETADA';
    const code = inst.quotation.orderCode ?? inst.quotation.folio;
    allEvents.push({
      id: `inst-${inst.id}`,
      kind: 'INSTALACION',
      date: inst.scheduledDate,
      time: inst.scheduledTime ?? null,
      title: `${code} · ${inst.quotation.clientName}`,
      subtitle: inst.crew ? `Cuadrilla: ${inst.crew}` : 'Instalación programada',
      meta: done ? 'Completada' : inst.status,
      overdue: !done && inst.scheduledDate < today,
      completed: done,
      assigneeId: null,
      assigneeName: inst.crew,
      taskId: null,
      clientId: inst.quotation.clientId,
      quotationId: inst.quotationId,
      quotationCode: code,
      caseId: null,
    });
  }

  // 12. COMPRA: supplier purchase orders (ADMIN only)
  if (user.role === 'ADMIN') {
    for (const p of purchases) {
      const done = p.status === 'RECIBIDA';
      const date = done ? (p.receivedDate ?? p.orderedDate) : (p.expectedDate ?? p.orderedDate);
      const isOverdue = !done && Boolean(p.expectedDate) && (p.expectedDate ?? '') < today;
      const docCode = p.quotation?.orderCode ?? p.quotation?.folio ?? null;
      allEvents.push({
        id: `cmp-${p.id}`,
        kind: 'COMPRA',
        date,
        time: null,
        title: `${p.folio} · ${p.supplier.name}`,
        subtitle: [
          done ? 'Recibida' : 'Ordenada',
          docCode ? `Pedido ${docCode}` : null,
          money(done ? (p.actualTotal ?? p.estimatedTotal) : p.estimatedTotal),
        ]
          .filter(Boolean)
          .join(' · '),
        meta: done ? 'Recibida' : 'Ordenada',
        overdue: isOverdue,
        completed: done,
        assigneeId: null,
        assigneeName: null,
        taskId: null,
        clientId: null,
        quotationId: p.quotationId,
        quotationCode: docCode,
        caseId: null,
      });
    }
  }

  allEvents.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.time ?? '99:99').localeCompare(b.time ?? '99:99') ||
      a.kind.localeCompare(b.kind) ||
      a.title.localeCompare(b.title)
  );

  const events = allEvents.filter((ev) => ev.date >= from && ev.date <= to);
  const overdue = allEvents.filter((ev) => ev.overdue);

  return { today, from, to, events, overdue };
}
