import { db } from '@/lib/db';
import { recordAudit } from '@/lib/server/audit';
import { dueScheduleFor } from '@/lib/server/payments';
import {
  addDaysIso,
  dateToIsoDay,
  isTaskOpen,
  isValidDueDate,
  todayIsoDate,
  type TaskPriority,
  type TaskType,
} from '@/lib/tasks';

export interface SyncAutoTasksResult {
  created: number;
  updated: number;
  reopened: number;
  closed: number;
  sinceDay: string;
}

interface InternalOwner {
  id: string;
  name: string;
  active: boolean;
  role: string;
}

interface DesiredAutoTask {
  autoKey: string;
  title: string;
  description: string;
  type: TaskType;
  priority: TaskPriority;
  dueDate: string;
  assigneeId: string | null;
  assigneeName: string | null;
  clientId: string | null;
  quotationId: string | null;
}

const PAYMENT_DUE_HORIZON_DAYS = 3;

let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function resolveDefaultUser(taskDefaultUserId: string | null): Promise<{ id: string; name: string } | null> {
  if (taskDefaultUserId) {
    const preferred = await db.user.findFirst({
      where: { id: taskDefaultUserId, active: true, role: { in: ['ADMIN', 'TIENDA'] } },
      select: { id: true, name: true },
    });
    if (preferred) return preferred;
  }

  const admin = await db.user.findFirst({
    where: { active: true, role: 'ADMIN' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true },
  });
  if (admin) return admin;

  return db.user.findFirst({
    where: { active: true, role: 'TIENDA' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true },
  });
}

function resolveOwner(
  clientOwner: InternalOwner | null | undefined,
  defaultUser: { id: string; name: string } | null
): { id: string; name: string } | null {
  if (
    clientOwner &&
    clientOwner.active &&
    (clientOwner.role === 'ADMIN' || clientOwner.role === 'TIENDA')
  ) {
    return { id: clientOwner.id, name: clientOwner.name };
  }
  return defaultUser;
}

async function runSyncAutoTasks(now: Date): Promise<SyncAutoTasksResult> {
  let settings = await db.settings.findUnique({ where: { id: 'default' } });
  if (!settings) {
    settings = await db.settings.create({ data: { id: 'default' } });
  }

  const today = todayIsoDate(now);
  let sinceDay = settings.taskSinceDay;
  if (!sinceDay || !isValidDueDate(sinceDay)) {
    sinceDay = addDaysIso(today, -30);
    await db.settings.update({
      where: { id: 'default' },
      data: { taskSinceDay: sinceDay },
    });
  }

  const defaultUser = await resolveDefaultUser(settings.taskDefaultUserId);
  const desiredMap = new Map<string, DesiredAutoTask>();

  const ownerSelect = { select: { id: true, name: true, active: true, role: true } } as const;

  // 1. FOLLOWUP: active clients with nextFollowUpAt (excluding PERDIDO)
  if (settings.taskRuleFollowup) {
    const clients = await db.client.findMany({
      where: {
        stage: { not: 'PERDIDO' },
        nextFollowUpAt: { not: null },
      },
      select: {
        id: true,
        name: true,
        company: true,
        stage: true,
        nextFollowUpAt: true,
        owner: ownerSelect,
        interactions: {
          where: { countsAsContact: true },
          orderBy: { occurredAt: 'desc' },
          take: 1,
          select: { occurredAt: true },
        },
      },
    });

    for (const c of clients) {
      if (!c.nextFollowUpAt) continue;
      const followUpDay = dateToIsoDay(c.nextFollowUpAt);
      if (followUpDay < sinceDay) continue;
      const lastContact = c.interactions[0];
      if (lastContact && dateToIsoDay(lastContact.occurredAt) >= followUpDay) continue;

      const owner = resolveOwner(c.owner, defaultUser);
      const autoKey = `auto:followup:${c.id}`;
      desiredMap.set(autoKey, {
        autoKey,
        title: `Seguimiento: ${c.company ? `${c.name} (${c.company})` : c.name}`,
        description: `Seguimiento programado en CRM para ${c.name} (etapa: ${c.stage}).`,
        type: 'SEGUIMIENTO',
        priority: followUpDay < today ? 'ALTA' : 'MEDIA',
        dueDate: followUpDay,
        assigneeId: owner?.id ?? null,
        assigneeName: owner?.name ?? null,
        clientId: c.id,
        quotationId: null,
      });
    }
  }

  // 2. DRAFT: internal/portal BORRADOR quotations stale for >= taskDraftDays
  if (settings.taskRuleDraft) {
    const drafts = await db.quotation.findMany({
      where: {
        status: 'BORRADOR',
        source: { not: 'DISTRIBUIDOR' },
      },
      select: {
        id: true,
        folio: true,
        clientId: true,
        clientName: true,
        updatedAt: true,
        client: { select: { owner: ownerSelect } },
      },
    });

    const draftDays = Math.max(0, settings.taskDraftDays);
    for (const q of drafts) {
      const updatedDay = dateToIsoDay(q.updatedAt);
      if (updatedDay < sinceDay) continue;
      const triggerDay = addDaysIso(updatedDay, draftDays);
      if (triggerDay > today) continue;

      const highDay = addDaysIso(updatedDay, Math.max(1, draftDays) * 2);
      const owner = resolveOwner(q.client?.owner, defaultUser);
      const autoKey = `auto:draft:${q.id}`;
      desiredMap.set(autoKey, {
        autoKey,
        title: `Enviar borrador ${q.folio} · ${q.clientName}`,
        description: `Cotización ${q.folio} en borrador desde ${updatedDay} (límite: ${settings.taskDraftDays} días).`,
        type: 'SEGUIMIENTO',
        priority: highDay <= today ? 'ALTA' : 'MEDIA',
        dueDate: triggerDay,
        assigneeId: owner?.id ?? null,
        assigneeName: owner?.name ?? null,
        clientId: q.clientId,
        quotationId: q.id,
      });
    }
  }

  // 3. EXPIRING: ENVIADA quotations (non-distributor) expiring within taskExpiringDays
  if (settings.taskRuleExpiring) {
    const sent = await db.quotation.findMany({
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
        client: { select: { owner: ownerSelect } },
      },
    });

    const horizonDay = addDaysIso(today, Math.max(0, settings.taskExpiringDays));
    for (const q of sent) {
      if (!q.validUntil) continue;
      const validDay = dateToIsoDay(q.validUntil);
      if (validDay < sinceDay) continue;
      if (validDay > horizonDay) continue;

      const owner = resolveOwner(q.client?.owner, defaultUser);
      const autoKey = `auto:expiring:${q.id}`;
      desiredMap.set(autoKey, {
        autoKey,
        title: `${validDay < today ? 'Cotización vencida ' : 'Cotización por vencer '}${q.folio} · ${q.clientName}`,
        description: `Cotización ${q.folio} enviada a ${q.clientName} con vigencia al ${validDay}.`,
        type: 'SEGUIMIENTO',
        priority: validDay <= today ? 'ALTA' : 'MEDIA',
        dueDate: validDay,
        assigneeId: owner?.id ?? null,
        assigneeName: owner?.name ?? null,
        clientId: q.clientId,
        quotationId: q.id,
      });
    }
  }

  // 4. PORTAL_REQUEST: pending client portal requests (SOLICITUD)
  if (settings.taskRulePortalRequest) {
    const requests = await db.quotation.findMany({
      where: {
        status: 'SOLICITUD',
        source: 'PORTAL',
      },
      select: {
        id: true,
        folio: true,
        clientId: true,
        clientName: true,
        createdAt: true,
        client: { select: { owner: ownerSelect } },
      },
    });

    for (const q of requests) {
      const createdDay = dateToIsoDay(q.createdAt);
      if (createdDay < sinceDay) continue;

      const owner = resolveOwner(q.client?.owner, defaultUser);
      const autoKey = `auto:portal_request:${q.id}`;
      desiredMap.set(autoKey, {
        autoKey,
        title: `Cotizar solicitud del portal ${q.folio} · ${q.clientName}`,
        description: `Solicitud recibida desde el portal de clientes el ${createdDay}, pendiente de cotizar.`,
        type: 'SEGUIMIENTO',
        priority: createdDay < today ? 'ALTA' : 'MEDIA',
        dueDate: createdDay,
        assigneeId: owner?.id ?? null,
        assigneeName: owner?.name ?? null,
        clientId: q.clientId,
        quotationId: q.id,
      });
    }
  }

  // 5. DISTRIBUTOR_APPROVAL: distributor sales pending factory review (POR_APROBAR)
  if (settings.taskRuleDistributorApproval) {
    const pendingSales = await db.quotation.findMany({
      where: {
        status: 'POR_APROBAR',
        source: 'DISTRIBUIDOR',
      },
      select: {
        id: true,
        folio: true,
        clientId: true,
        clientName: true,
        submittedAt: true,
        updatedAt: true,
        createdAt: true,
        client: { select: { name: true, owner: ownerSelect } },
      },
    });

    for (const q of pendingSales) {
      const anchor = q.submittedAt ?? q.updatedAt ?? q.createdAt;
      const anchorDay = dateToIsoDay(anchor);
      if (anchorDay < sinceDay) continue;

      const owner = resolveOwner(q.client?.owner, defaultUser);
      const autoKey = `auto:distributor_approval:${q.id}`;
      desiredMap.set(autoKey, {
        autoKey,
        title: `Revisar venta de distribuidor ${q.folio} · ${q.client?.name ?? q.clientName}`,
        description: `Venta de distribuidor ${q.folio} enviada el ${anchorDay} en estado POR_APROBAR, pendiente de revisión de fábrica.`,
        type: 'PRODUCCION',
        priority: 'ALTA',
        dueDate: anchorDay,
        assigneeId: owner?.id ?? null,
        assigneeName: owner?.name ?? null,
        clientId: q.clientId,
        quotationId: q.id,
      });
    }
  }

  // 6. PAYMENT_DUE: upcoming (3 days) or overdue PaymentDue entries with balance > 0
  if (settings.taskRulePaymentDue) {
    const withDues = await db.quotation.findMany({
      where: {
        dues: { some: {} },
        status: { not: 'CANCELADA' },
      },
      select: {
        id: true,
        folio: true,
        orderCode: true,
        clientId: true,
        clientName: true,
        client: { select: { owner: ownerSelect } },
      },
    });

    const upcomingHorizon = addDaysIso(today, PAYMENT_DUE_HORIZON_DAYS);
    for (const q of withDues) {
      const schedule = await dueScheduleFor(q.id, today);
      const owner = resolveOwner(q.client?.owner, defaultUser);
      const docCode = q.orderCode ?? q.folio;

      for (const entry of schedule) {
        if (entry.status === 'CUBIERTO' || entry.outstanding <= 0) continue;
        if (entry.dueDate < sinceDay) continue;
        if (entry.dueDate > upcomingHorizon) continue;

        const autoKey = `auto:payment_due:${entry.id}`;
        const noteSuffix = entry.note ? ` Nota: ${entry.note}` : '';
        desiredMap.set(autoKey, {
          autoKey,
          title: `${entry.dueDate < today ? 'Cobro vencido' : 'Cobro próximo'} ${docCode} · ${q.clientName}`,
          description: `Vencimiento del ${entry.dueDate} con saldo pendiente de $${entry.outstanding.toFixed(2)} (pactado: $${entry.amount.toFixed(2)}).${noteSuffix}`,
          type: 'COBRANZA',
          priority: entry.dueDate < today ? 'URGENTE' : 'ALTA',
          dueDate: entry.dueDate,
          assigneeId: owner?.id ?? null,
          assigneeName: owner?.name ?? null,
          clientId: q.clientId,
          quotationId: q.id,
        });
      }
    }
  }

  // 7. WARRANTY_OPEN: open WarrantyCase records with no scheduled date
  if (settings.taskRuleWarrantyOpen) {
    const openCases = await db.warrantyCase.findMany({
      where: {
        status: 'ABIERTO',
        scheduledFor: null,
      },
      select: {
        id: true,
        number: true,
        lineLabel: true,
        problem: true,
        createdAt: true,
        quotationId: true,
        quotation: {
          select: {
            folio: true,
            orderCode: true,
            clientId: true,
            clientName: true,
            client: { select: { owner: ownerSelect } },
          },
        },
      },
    });

    for (const wc of openCases) {
      const openedDay = dateToIsoDay(wc.createdAt);
      if (openedDay < sinceDay) continue;

      const owner = resolveOwner(wc.quotation.client?.owner, defaultUser);
      const docCode = wc.quotation.orderCode ?? wc.quotation.folio;
      const autoKey = `auto:warranty_open:${wc.id}`;
      desiredMap.set(autoKey, {
        autoKey,
        title: `Programar posventa P${wc.number} (${docCode}) · ${wc.quotation.clientName}`,
        description: `Incidencia P${wc.number} abierta sin fecha programada: ${wc.lineLabel} — ${wc.problem}.`,
        type: 'VISITA',
        priority: 'ALTA',
        dueDate: openedDay,
        assigneeId: owner?.id ?? null,
        assigneeName: owner?.name ?? null,
        clientId: wc.quotation.clientId,
        quotationId: wc.quotationId,
      });
    }
  }

  // 8. MEASURE: scheduled Measurement site visits
  if (settings.taskRuleMeasure) {
    const visits = await db.measurement.findMany({
      where: {
        status: 'PROGRAMADA',
        scheduledDate: { not: null },
      },
      select: {
        id: true,
        title: true,
        address: true,
        scheduledDate: true,
        clientId: true,
        client: { select: { name: true, owner: ownerSelect } },
      },
    });

    for (const v of visits) {
      if (!v.scheduledDate || v.scheduledDate < sinceDay) continue;
      const owner = resolveOwner(v.client.owner, defaultUser);
      const autoKey = `auto:measure:${v.id}`;
      desiredMap.set(autoKey, {
        autoKey,
        title: `Levantamiento: ${v.title}`,
        description: `Visita de medición en obra para ${v.client.name}${v.address ? ` (${v.address})` : ''}.`,
        type: 'VISITA',
        priority: v.scheduledDate < today ? 'ALTA' : 'MEDIA',
        dueDate: v.scheduledDate,
        assigneeId: owner?.id ?? null,
        assigneeName: owner?.name ?? null,
        clientId: v.clientId,
        quotationId: null,
      });
    }
  }

  // Reconcile against existing auto tasks
  const existingRows = await db.task.findMany({
    where: { autoKey: { not: null } },
  });
  const existingByKey = new Map<string, (typeof existingRows)[number]>();
  for (const row of existingRows) {
    if (row.autoKey) existingByKey.set(row.autoKey, row);
  }

  let created = 0;
  let updated = 0;
  let reopened = 0;
  let closed = 0;

  for (const [autoKey, desired] of desiredMap.entries()) {
    const existing = existingByKey.get(autoKey);
    if (!existing) {
      await db.task.create({
        data: {
          title: desired.title,
          description: desired.description,
          type: desired.type,
          priority: desired.priority,
          status: 'PENDIENTE',
          dueDate: desired.dueDate,
          assigneeId: desired.assigneeId,
          assigneeName: desired.assigneeName,
          createdById: null,
          createdByName: 'Automático',
          clientId: desired.clientId,
          quotationId: desired.quotationId,
          autoKey,
          closedBy: null,
        },
      });
      created++;
      continue;
    }

    if (!isTaskOpen(existing.status)) {
      if (existing.closedBy !== 'AUTO') continue;
      await db.task.update({
        where: { id: existing.id },
        data: {
          title: desired.title,
          description: desired.description,
          type: desired.type,
          priority: desired.priority,
          dueDate: desired.dueDate,
          assigneeId: existing.assigneeId ?? desired.assigneeId,
          assigneeName: existing.assigneeId ? existing.assigneeName : desired.assigneeName,
          clientId: desired.clientId,
          quotationId: desired.quotationId,
          status: 'PENDIENTE',
          completedAt: null,
          closedBy: null,
        },
      });
      reopened++;
      continue;
    }

    const needsAssigneeBackfill = !existing.assigneeId && desired.assigneeId !== null;
    const changed =
      existing.title !== desired.title ||
      (existing.description ?? '') !== desired.description ||
      existing.type !== desired.type ||
      existing.priority !== desired.priority ||
      existing.dueDate !== desired.dueDate ||
      existing.clientId !== desired.clientId ||
      existing.quotationId !== desired.quotationId ||
      needsAssigneeBackfill;

    if (changed) {
      await db.task.update({
        where: { id: existing.id },
        data: {
          title: desired.title,
          description: desired.description,
          type: desired.type,
          priority: desired.priority,
          dueDate: desired.dueDate,
          clientId: desired.clientId,
          quotationId: desired.quotationId,
          ...(needsAssigneeBackfill
            ? { assigneeId: desired.assigneeId, assigneeName: desired.assigneeName }
            : {}),
        },
      });
      updated++;
    }
  }

  for (const existing of existingRows) {
    if (!existing.autoKey || desiredMap.has(existing.autoKey)) continue;
    if (!isTaskOpen(existing.status)) continue;
    await db.task.update({
      where: { id: existing.id },
      data: {
        status: 'HECHA',
        completedAt: now,
        closedBy: 'AUTO',
      },
    });
    closed++;
  }

  if (created + updated + reopened + closed > 0) {
    await recordAudit({
      userRole: 'SISTEMA',
      userName: 'Motor de tareas',
      action: 'TASKS_AUTO_SYNC',
      entity: 'Task',
      entityId: 'auto-sync',
      summary: `Sincronización automática: +${created} creadas, ${updated} actualizadas, ${reopened} reabiertas, ${closed} cerradas (desde ${sinceDay})`,
    });
  }

  return { created, updated, reopened, closed, sinceDay };
}

/** Synchronizes automatic tasks idempotently using a serialized in-process queue. */
export function syncAutoTasks(options?: { now?: Date }): Promise<SyncAutoTasksResult> {
  const now = options?.now ?? new Date();
  return enqueue(() => runSyncAutoTasks(now));
}

/** Fire-and-log wrapper for read endpoints so sync failures never break GET responses. */
export async function syncAutoTasksQuietly(): Promise<void> {
  try {
    await syncAutoTasks();
  } catch (err) {
    console.error('[tasks/auto] sync failed:', err);
  }
}

/** Moves open automatic tasks linked to a client to its new owner (or default internal user). */
export async function moveAutoTasksToOwner(
  clientId: string,
  newOwnerId: string | null
): Promise<{ moved: number }> {
  const settings = await db.settings.findUnique({
    where: { id: 'default' },
    select: { taskDefaultUserId: true },
  });

  let target: { id: string; name: string } | null = null;
  if (newOwnerId) {
    target = await db.user.findFirst({
      where: { id: newOwnerId, active: true, role: { in: ['ADMIN', 'TIENDA'] } },
      select: { id: true, name: true },
    });
  }
  if (!target) {
    target = await resolveDefaultUser(settings?.taskDefaultUserId ?? null);
  }

  const res = await db.task.updateMany({
    where: {
      clientId,
      autoKey: { not: null },
      status: { in: ['PENDIENTE', 'EN_PROGRESO'] },
    },
    data: {
      assigneeId: target?.id ?? null,
      assigneeName: target?.name ?? null,
    },
  });

  if (res.count > 0) {
    await recordAudit({
      userRole: 'SISTEMA',
      userName: 'Motor de tareas',
      action: 'TASKS_AUTO_REASSIGNED',
      entity: 'Client',
      entityId: clientId,
      summary: `Reasignadas ${res.count} tarea(s) automática(s) pendiente(s) a ${target?.name ?? 'sin asignar'}`,
    });
  }

  return { moved: res.count };
}
