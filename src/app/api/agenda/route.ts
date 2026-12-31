/* Calendario / Agenda operativa unificada:
   producción (entrada/término), entregas (compromiso y realizadas), instalaciones
   (agendadas y realizadas — nunca distribuidor ni maquila), vencimientos de cobro,
   citas de posventa y seguimientos comerciales del CRM. */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server/auth';
import { dueSchedule, summarizePayments, todayDay } from '@/lib/payments';
import { money } from '@/lib/format';
import { internalDocumentsWhere } from '@/lib/server/distributors';
import { syncAutoTasksQuietly } from '@/lib/server/tasks/auto';

export type AgendaItemKind =
  | 'PRODUCCION'
  | 'ENTREGA'
  | 'INSTALACION'
  | 'COBRO'
  | 'POSVENTA'
  | 'SEGUIMIENTO';

export interface AgendaItem {
  id: string;
  kind: AgendaItemKind;
  /** yyyy-MM-dd */
  date: string;
  overdue: boolean;
  completed?: boolean;
  title: string;
  subtitle: string;
  meta?: string;
  reschedule?: 'delivery' | 'installation' | 'followup';
  quotationId?: string;
  clientId?: string;
  caseId?: string;
}

function daysBetween(dayA: string, dayB: string): number {
  const a = new Date(`${dayA}T12:00:00Z`).getTime();
  const b = new Date(`${dayB}T12:00:00Z`).getTime();
  return Math.max(0, Math.round((b - a) / 86400000));
}

export async function GET(req: NextRequest) {
  const denied = await requireRole(req, 'ADMIN', 'TIENDA');
  if (denied) return denied;

  await syncAutoTasksQuietly();

  const includeCompleted = req.nextUrl.searchParams.get('includeCompleted') === '1';
  const today = todayDay();

  const [
    productionOrders,
    finishedOrders,
    deliveryOrders,
    completedDeliveries,
    installOrders,
    dueOrders,
    cases,
    clients,
  ] = await Promise.all([
    db.quotation.findMany({
      where: {
        ...internalDocumentsWhere,
        orderCode: { not: null },
        status: 'PRODUCCION',
        productionStartedAt: { not: null },
      },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        title: true,
        source: true,
        clientName: true,
        client: { select: { name: true, company: true } },
        productionStartedAt: true,
      },
    }),
    includeCompleted
      ? db.quotation.findMany({
          where: {
            ...internalDocumentsWhere,
            orderCode: { not: null },
            status: { in: ['TERMINADO', 'ENTREGADA'] },
            productionFinishedAt: { not: null },
          },
          select: {
            id: true,
            folio: true,
            orderCode: true,
            title: true,
            source: true,
            clientName: true,
            client: { select: { name: true, company: true } },
            productionStartedAt: true,
            productionFinishedAt: true,
          },
        })
      : Promise.resolve([]),
    db.quotation.findMany({
      where: {
        ...internalDocumentsWhere,
        orderCode: { not: null },
        status: { in: ['PRODUCCION', 'TERMINADO'] },
        estimatedDeliveryAt: { not: null },
      },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        title: true,
        status: true,
        source: true,
        clientName: true,
        client: { select: { name: true, company: true } },
        estimatedDeliveryAt: true,
      },
    }),
    includeCompleted
      ? db.delivery.findMany({
          where: {
            kind: 'ENTREGA',
            adjustment: null,
          },
          select: {
            id: true,
            quotationId: true,
            deliveredAt: true,
            mode: true,
            receiverName: true,
            installation: true,
            quotation: {
              select: {
                folio: true,
                orderCode: true,
                source: true,
                clientName: true,
                client: { select: { name: true, company: true } },
              },
            },
          },
          orderBy: { deliveredAt: 'desc' },
          take: 200,
        })
      : Promise.resolve([]),
    db.quotation.findMany({
      where: {
        ...internalDocumentsWhere,
        orderCode: { not: null },
        kind: 'MUEBLE',
        source: { not: 'DISTRIBUIDOR' },
        status: { not: 'CANCELADA' },
        includesInstallation: true,
      },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        title: true,
        status: true,
        clientName: true,
        estimatedDeliveryAt: true,
        installationScheduledAt: true,
        installationCompletedAt: true,
        installerName: true,
        installationNotes: true,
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
        source: true,
        clientName: true,
        client: { select: { name: true, company: true } },
        payments: { select: { kind: true, amount: true } },
        dues: { select: { id: true, dueDate: true, amount: true, note: true, createdAt: true } },
      },
    }),
    db.warrantyCase.findMany({
      where: {
        status: { not: 'RESUELTO' },
        scheduledFor: { not: null },
      },
      select: {
        id: true,
        quotationId: true,
        number: true,
        lineLabel: true,
        qty: true,
        status: true,
        scheduledFor: true,
        scheduleNote: true,
        quotation: { select: { orderCode: true, clientName: true } },
      },
    }),
    db.client.findMany({
      where: {
        stage: { not: 'PERDIDO' },
        kind: { not: 'DISTRIBUIDOR' },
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
  ]);

  const items: AgendaItem[] = [];
  const partyOf = (q: { source: string; clientName: string; client: { name: string; company: string | null } | null }) =>
    q.source === 'DISTRIBUIDOR' && q.client ? q.client.company || q.client.name : q.clientName;

  for (const o of productionOrders) {
    if (!o.productionStartedAt) continue;
    const date = o.productionStartedAt.toISOString().slice(0, 10);
    const elapsed = daysBetween(date, today);
    items.push({
      id: `prod-start-${o.id}`,
      kind: 'PRODUCCION',
      date,
      overdue: false,
      title: `${o.orderCode ?? o.folio} · ${partyOf(o)}`,
      subtitle: `Entró a producción (${elapsed} ${elapsed === 1 ? 'día' : 'días'} en taller)${o.title ? ` · ${o.title}` : ''}`,
      meta: 'En producción',
      quotationId: o.id,
    });
  }

  for (const o of finishedOrders) {
    if (!o.productionFinishedAt) continue;
    const date = o.productionFinishedAt.toISOString().slice(0, 10);
    const duration = o.productionStartedAt
      ? daysBetween(o.productionStartedAt.toISOString().slice(0, 10), date)
      : null;
    items.push({
      id: `prod-end-${o.id}`,
      kind: 'PRODUCCION',
      date,
      overdue: false,
      completed: true,
      title: `${o.orderCode ?? o.folio} · ${partyOf(o)}`,
      subtitle: `Terminado en taller${duration !== null ? ` (${duration} d)` : ''}${o.title ? ` · ${o.title}` : ''}`,
      meta: 'Terminado',
      quotationId: o.id,
    });
  }

  for (const o of deliveryOrders) {
    if (!o.estimatedDeliveryAt) continue;
    const date = o.estimatedDeliveryAt.toISOString().slice(0, 10);
    items.push({
      id: `ent-${o.id}`,
      kind: 'ENTREGA',
      date,
      overdue: date < today,
      title: `${o.orderCode ?? o.folio} · ${partyOf(o)}`,
      subtitle: o.title || (o.status === 'TERMINADO' ? 'Terminado — listo para entregar' : 'Entrega compromiso'),
      meta: o.status === 'TERMINADO' ? 'Terminado' : 'En producción',
      reschedule: 'delivery',
      quotationId: o.id,
    });
  }

  for (const d of completedDeliveries) {
    const date = d.deliveredAt.toISOString().slice(0, 10);
    items.push({
      id: `ent-done-${d.id}`,
      kind: 'ENTREGA',
      date,
      overdue: false,
      completed: true,
      title: `${d.quotation.orderCode ?? d.quotation.folio} · ${partyOf(d.quotation)}`,
      subtitle: `Entregado${d.receiverName ? ` · recibió ${d.receiverName}` : ''}${d.installation ? ' (con instalación)' : ''}`,
      meta: 'Entregado',
      quotationId: d.quotationId,
    });
  }

  const unscheduledInstallations: {
    quotationId: string;
    folio: string;
    orderCode: string | null;
    clientName: string;
    status: string;
    estimatedDeliveryAt: string | null;
  }[] = [];

  for (const o of installOrders) {
    if (o.installationCompletedAt) {
      if (includeCompleted) {
        const date = o.installationCompletedAt.toISOString().slice(0, 10);
        items.push({
          id: `inst-done-${o.id}`,
          kind: 'INSTALACION',
          date,
          overdue: false,
          completed: true,
          title: `${o.orderCode ?? o.folio} · ${o.clientName}`,
          subtitle: `Instalada${o.installerName ? ` · ${o.installerName}` : ''}`,
          meta: 'Instalada',
          quotationId: o.id,
        });
      }
      continue;
    }
    if (o.installationScheduledAt) {
      const date = o.installationScheduledAt.toISOString().slice(0, 10);
      items.push({
        id: `inst-${o.id}`,
        kind: 'INSTALACION',
        date,
        overdue: date < today,
        title: `${o.orderCode ?? o.folio} · ${o.clientName}`,
        subtitle:
          [o.installerName ? `Cuadrilla: ${o.installerName}` : null, o.installationNotes || null]
            .filter(Boolean)
            .join(' · ') || 'Instalación agendada',
        meta: 'Agendada',
        reschedule: 'installation',
        quotationId: o.id,
      });
    } else {
      unscheduledInstallations.push({
        quotationId: o.id,
        folio: o.folio,
        orderCode: o.orderCode,
        clientName: o.clientName,
        status: o.status,
        estimatedDeliveryAt: o.estimatedDeliveryAt ? o.estimatedDeliveryAt.toISOString() : null,
      });
    }
  }

  for (const o of dueOrders) {
    const collected = summarizePayments(0, o.payments).collected;
    const party = partyOf(o);
    const schedule = dueSchedule(o.dues, collected, today);
    for (const d of schedule) {
      if (d.status === 'CUBIERTO') continue;
      items.push({
        id: `cob-${d.id}`,
        kind: 'COBRO',
        date: d.dueDate,
        overdue: d.dueDate < today,
        title: `${o.orderCode ?? o.folio} · ${party}`,
        subtitle: `Vencimiento de cobro: ${money(d.outstanding)}${d.daysLate > 0 ? ` (${d.daysLate} d atraso)` : ''}`,
        meta: money(d.outstanding),
        quotationId: o.id,
      });
    }
  }

  for (const c of cases) {
    if (!c.scheduledFor) continue;
    const date = c.scheduledFor.toISOString().slice(0, 10);
    const folio = `${c.quotation.orderCode ?? 'S/N'}-P${c.number}`;
    items.push({
      id: `pos-${c.id}`,
      kind: 'POSVENTA',
      date,
      overdue: date < today,
      title: `Caso ${folio} · ${c.quotation.clientName}`,
      subtitle: `${c.qty} × ${c.lineLabel}${c.scheduleNote ? ` — ${c.scheduleNote}` : ''}`,
      meta: c.status === 'PROGRAMADO' ? 'Programado' : 'Abierto',
      quotationId: c.quotationId,
      caseId: c.id,
    });
  }

  for (const c of clients) {
    if (!c.nextFollowUpAt) continue;
    const date = c.nextFollowUpAt.toISOString().slice(0, 10);
    items.push({
      id: `seg-${c.id}`,
      kind: 'SEGUIMIENTO',
      date,
      overdue: date < today,
      title: c.name,
      subtitle: [c.company, c.phone].filter(Boolean).join(' · ') || 'Seguimiento comercial',
      meta: c.stage,
      reschedule: 'followup',
      clientId: c.id,
    });
  }

  items.sort(
    (a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title)
  );

  return NextResponse.json({ today, items, unscheduledInstallations });
}
