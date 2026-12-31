/* E2E: motor de tareas automáticas idempotente (syncAutoTasks) adaptado a Nahú Cocinas (#60).
   Cubre las 7 reglas, taskSinceDay, idempotencia, closedBy USER vs AUTO, reasignación
   al cambiar Client.ownerId, triggers en GET /api/tasks, /summary y /agenda, AuditLog y RBAC.
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-auto-tasks.db bun scripts/e2e-auto-tasks.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { syncAutoTasks } from '@/lib/server/tasks/auto';
import { POST as syncRoute } from '@/app/api/tasks/sync/route';
import { GET as listTasksRoute } from '@/app/api/tasks/route';
import { GET as summaryRoute } from '@/app/api/tasks/summary/route';
import { GET as agendaRoute } from '@/app/api/agenda/route';
import { PATCH as patchTaskRoute } from '@/app/api/tasks/[id]/route';
import { PATCH as patchClientRoute } from '@/app/api/clients/[id]/route';
import { PUT as putSettingsRoute } from '@/app/api/settings/route';
import { addDaysIso, todayIsoDate } from '@/lib/tasks';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una base temporal (DATABASE_URL=file:/tmp/copia.db)');
  process.exit(2);
}

type Json = Record<string, any>;
let passed = 0;
let failures = 0;

function check(cond: boolean, msg: string, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

const req = (method: string, path: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function call<T = Json>(res: Response): Promise<{ status: number; json: T }> {
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}

const dayNoon = (iso: string) => new Date(`${iso}T12:00:00.000Z`);

const stamp = Date.now();
const today = todayIsoDate();
const userIds: string[] = [];
const clientIds: string[] = [];
const quotationIds: string[] = [];
const deliveryIds: string[] = [];
const caseIds: string[] = [];
const paymentIds: string[] = [];

async function main() {
  // Reset Settings to clean defaults for deterministic test runs
  await db.settings.upsert({
    where: { id: 'default' },
    update: {
      taskRuleFollowup: true,
      taskRuleDraft: true,
      taskRuleExpiring: true,
      taskRulePortalRequest: true,
      taskRuleDistributorApproval: true,
      taskRulePaymentDue: true,
      taskRuleWarrantyOpen: true,
      taskDraftDays: 3,
      taskExpiringDays: 3,
      taskDefaultUserId: null,
      taskSinceDay: null,
    },
    create: { id: 'default' },
  });

  const makeUser = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR', label: string, idx: string) => {
    const passwordHash = await hashPassword('ClaveSegura123!');
    let clientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const c = await db.client.create({
        data: {
          name: `ZZ-AUTO ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-6)}${idx}`,
        },
      });
      clientId = c.id;
      clientIds.push(c.id);
    }
    const u = await db.user.create({
      data: {
        name: `ZZ-AUTO ${label}`,
        email: `zz-auto-${label.toLowerCase()}-${stamp}-${idx}@test.local`,
        passwordHash,
        role,
        clientId,
      },
    });
    userIds.push(u.id);
    const token = await createSession({ id: u.id, role, passwordHash });
    return { user: u, cookie: `nahu_session=${token}`, clientId };
  };

  const admin = await makeUser('ADMIN', 'Admin', '01');
  const tiendaA = await makeUser('TIENDA', 'TiendaA', '02');
  const tiendaB = await makeUser('TIENDA', 'TiendaB', '03');
  const cliente = await makeUser('CLIENTE', 'Cliente', '04');
  const dist = await makeUser('DISTRIBUIDOR', 'Dist', '05');

  // 1) RBAC on POST /api/tasks/sync
  check((await syncRoute(req('POST', '/api/tasks/sync', null))).status === 401, 'POST /api/tasks/sync sin sesión devuelve 401');
  check((await syncRoute(req('POST', '/api/tasks/sync', cliente.cookie))).status === 403, 'POST /api/tasks/sync como CLIENTE devuelve 403');
  check((await syncRoute(req('POST', '/api/tasks/sync', dist.cookie))).status === 403, 'POST /api/tasks/sync como DISTRIBUIDOR devuelve 403');

  // Set default user to admin so task assignment is deterministic
  const rDefault = await call(
    await putSettingsRoute(req('PUT', '/api/settings', admin.cookie, { taskDefaultUserId: admin.user.id }))
  );
  check(rDefault.status === 200 && rDefault.json.taskDefaultUserId === admin.user.id, 'PUT /api/settings guarda taskDefaultUserId');

  // 2) Lazy taskSinceDay initialization (today - 30d)
  const expectedSince = addDaysIso(today, -30);
  const oldFollowUpDay = addDaysIso(today, -45);
  const oldClient = await db.client.create({
    data: {
      name: `ZZ-AUTO Old ${stamp}`,
      stage: 'CONTACTADO',
      nextFollowUpAt: dayNoon(oldFollowUpDay),
    },
  });
  clientIds.push(oldClient.id);

  // Rule 1: FOLLOWUP (active + lost)
  const followUpClient = await db.client.create({
    data: {
      name: `ZZ-AUTO FollowUp ${stamp}`,
      stage: 'NEGOCIACION',
      nextFollowUpAt: dayNoon(today),
      ownerId: tiendaA.user.id,
    },
  });
  clientIds.push(followUpClient.id);

  const lostClient = await db.client.create({
    data: {
      name: `ZZ-AUTO Lost ${stamp}`,
      stage: 'PERDIDO',
      nextFollowUpAt: dayNoon(today),
    },
  });
  clientIds.push(lostClient.id);

  // Rule 2: DRAFT (stale internal draft + distributor draft ignored)
  const draftQuote = await db.quotation.create({
    data: {
      folio: `ZZ-AUTO-DFT-${stamp}`,
      source: 'TIENDA',
      status: 'BORRADOR',
      clientId: followUpClient.id,
      clientName: followUpClient.name,
      totalWithIva: 10000,
    },
  });
  quotationIds.push(draftQuote.id);
  const fourDaysAgo = dayNoon(addDaysIso(today, -4));
  await db.$executeRaw`UPDATE Quotation SET updatedAt = ${fourDaysAgo.getTime()} WHERE id = ${draftQuote.id}`;

  const distDraft = await db.quotation.create({
    data: {
      folio: `ZZ-AUTO-DDF-${stamp}`,
      source: 'DISTRIBUIDOR',
      status: 'BORRADOR',
      clientId: dist.clientId,
      clientName: 'Dist Draft',
      totalWithIva: 5000,
    },
  });
  quotationIds.push(distDraft.id);
  await db.$executeRaw`UPDATE Quotation SET updatedAt = ${fourDaysAgo.getTime()} WHERE id = ${distDraft.id}`;

  // Rule 3: EXPIRING (ENVIADA with validUntil in 2 days)
  const expiringQuote = await db.quotation.create({
    data: {
      folio: `ZZ-AUTO-EXP-${stamp}`,
      source: 'TIENDA',
      status: 'ENVIADA',
      clientId: followUpClient.id,
      clientName: followUpClient.name,
      validUntil: dayNoon(addDaysIso(today, 2)),
      totalWithIva: 12000,
    },
  });
  quotationIds.push(expiringQuote.id);

  // Rule 4: PORTAL_REQUEST (PORTAL + SOLICITUD)
  const portalQuote = await db.quotation.create({
    data: {
      folio: `ZZ-AUTO-PRT-${stamp}`,
      source: 'PORTAL',
      status: 'SOLICITUD',
      clientId: cliente.clientId,
      clientName: 'Cliente Portal',
      totalWithIva: 8000,
    },
  });
  quotationIds.push(portalQuote.id);

  // Rule 5: DISTRIBUTOR_APPROVAL (DISTRIBUIDOR + POR_APROBAR)
  const distQuote = await db.quotation.create({
    data: {
      folio: `ZZ-AUTO-DAP-${stamp}`,
      source: 'DISTRIBUIDOR',
      status: 'POR_APROBAR',
      clientId: dist.clientId,
      clientName: 'Dist Venta',
      submittedAt: dayNoon(today),
      totalWithIva: 15000,
      distributorTotal: 10000,
    },
  });
  quotationIds.push(distQuote.id);

  // Rule 6: PAYMENT_DUE (upcoming in 2 days with balance)
  const payOrder = await db.quotation.create({
    data: {
      folio: `ZZ-AUTO-PAY-${stamp}`,
      orderCode: `PED-AUTO-${stamp}`,
      source: 'TIENDA',
      status: 'PRODUCCION',
      clientId: followUpClient.id,
      clientName: followUpClient.name,
      totalWithIva: 2000,
    },
  });
  quotationIds.push(payOrder.id);

  const due = await db.paymentDue.create({
    data: {
      quotationId: payOrder.id,
      dueDate: dayNoon(addDaysIso(today, 2)),
      amount: 1000,
      note: 'Anticipo',
    },
  });

  // Rule 7: WARRANTY_OPEN (ABIERTO + scheduledFor: null)
  const delivery = await db.delivery.create({
    data: {
      quotationId: payOrder.id,
      kind: 'ENTREGA',
      deliveredAt: dayNoon(addDaysIso(today, -2)),
      orderRev: 1,
      mode: 'TALLER',
    },
  });
  deliveryIds.push(delivery.id);

  const warrantyCase = await db.warrantyCase.create({
    data: {
      quotationId: payOrder.id,
      number: 1,
      deliveryId: delivery.id,
      orderRev: 1,
      lineKey: 'line-1',
      lineLabel: 'Gabinete base',
      qty: 1,
      problem: 'Puerta desalineada',
      occurredAt: dayNoon(today),
      status: 'ABIERTO',
      scheduledFor: null,
    },
  });
  caseIds.push(warrantyCase.id);

  // First sync: creates all 7 rules and initializes taskSinceDay
  const sync1 = await syncAutoTasks();
  check(sync1.sinceDay === expectedSince, 'taskSinceDay se inicializa a hoy - 30 días', `${sync1.sinceDay}`);
  check(sync1.created === 7, 'syncAutoTasks crea exactamente las 7 tareas automáticas', `created=${sync1.created}`);

  const findAuto = (key: string) => db.task.findUnique({ where: { autoKey: key } });
  const tFollowUp = await findAuto(`auto:followup:${followUpClient.id}`);
  const tOld = await findAuto(`auto:followup:${oldClient.id}`);
  const tLost = await findAuto(`auto:followup:${lostClient.id}`);
  const tDraft = await findAuto(`auto:draft:${draftQuote.id}`);
  const tDistDraft = await findAuto(`auto:draft:${distDraft.id}`);
  const tExpiring = await findAuto(`auto:expiring:${expiringQuote.id}`);
  const tPortal = await findAuto(`auto:portal_request:${portalQuote.id}`);
  const tDistApprove = await findAuto(`auto:distributor_approval:${distQuote.id}`);
  const tPayment = await findAuto(`auto:payment_due:${due.id}`);
  const tWarranty = await findAuto(`auto:warranty_open:${warrantyCase.id}`);

  check(Boolean(tFollowUp) && tFollowUp!.assigneeId === tiendaA.user.id, 'FOLLOWUP creada y asignada al owner del cliente');
  check(!tOld, 'FOLLOWUP anterior a taskSinceDay es ignorado');
  check(!tLost, 'FOLLOWUP de cliente PERDIDO es ignorado');
  check(Boolean(tDraft), 'DRAFT creada tras taskDraftDays');
  check(!tDistDraft, 'DRAFT de distribuidor es ignorado');
  check(Boolean(tExpiring), 'EXPIRING creada dentro de taskExpiringDays');
  check(Boolean(tPortal), 'PORTAL_REQUEST creada para SOLICITUD del portal');
  check(Boolean(tDistApprove), 'DISTRIBUTOR_APPROVAL creada para POR_APROBAR');
  check(Boolean(tPayment), 'PAYMENT_DUE creada para vencimiento próximo con saldo');
  check(Boolean(tWarranty), 'WARRANTY_OPEN creada para incidencia abierta sin cita');

  // AuditLog recorded TASKS_AUTO_SYNC
  const auditCountAfterSync1 = await db.auditLog.count({ where: { action: 'TASKS_AUTO_SYNC' } });
  check(auditCountAfterSync1 >= 1, 'AuditLog registra TASKS_AUTO_SYNC cuando hay cambios');

  // 3) Double-run idempotency
  const sync2 = await syncAutoTasks();
  check(
    sync2.created === 0 && sync2.updated === 0 && sync2.reopened === 0 && sync2.closed === 0,
    'Ejecutar syncAutoTasks dos veces seguidas es 100% idempotente',
    JSON.stringify(sync2)
  );
  const auditCountAfterSync2 = await db.auditLog.count({ where: { action: 'TASKS_AUTO_SYNC' } });
  check(auditCountAfterSync2 === auditCountAfterSync1, 'AuditLog NO se duplica cuando no hay cambios');

  // 4) Reassign Client.ownerId moves open auto-tasks
  const rMove = await call(
    await patchClientRoute(req('PATCH', `/api/clients/${followUpClient.id}`, admin.cookie, { ownerId: tiendaB.user.id }), {
      params: Promise.resolve({ id: followUpClient.id }),
    })
  );
  check(rMove.status === 200, 'PATCH /api/clients/[id] cambia ownerId a tiendaB');
  const movedFollowUp = await findAuto(`auto:followup:${followUpClient.id}`);
  check(movedFollowUp?.assigneeId === tiendaB.user.id, 'moveAutoTasksToOwner reasigna tarea automática pendiente a tiendaB');

  // 5) FOLLOWUP move, countsAsContact: false (stays open), countsAsContact: true (auto-closes), reschedule (reopens)
  const tomorrow = addDaysIso(today, 1);
  await db.client.update({ where: { id: followUpClient.id }, data: { nextFollowUpAt: dayNoon(tomorrow) } });
  await syncAutoTasks();
  check((await findAuto(`auto:followup:${followUpClient.id}`))?.dueDate === tomorrow, 'FOLLOWUP se mueve cuando cambia nextFollowUpAt');

  await db.interaction.create({
    data: {
      clientId: followUpClient.id,
      type: 'NOTA',
      content: 'Nota interna que no cuenta como contacto',
      occurredAt: dayNoon(tomorrow),
      countsAsContact: false,
    },
  });
  await syncAutoTasks();
  check((await findAuto(`auto:followup:${followUpClient.id}`))?.status === 'PENDIENTE', 'FOLLOWUP sigue abierta con countsAsContact = false');

  await db.interaction.create({
    data: {
      clientId: followUpClient.id,
      type: 'LLAMADA',
      content: 'Contacto real',
      occurredAt: dayNoon(tomorrow),
      countsAsContact: true,
    },
  });
  await syncAutoTasks();
  const closedFollowUp = await findAuto(`auto:followup:${followUpClient.id}`);
  check(closedFollowUp?.status === 'HECHA' && closedFollowUp?.closedBy === 'AUTO', 'FOLLOWUP se cierra sola (closedBy=AUTO) con contacto real');

  const inThreeDays = addDaysIso(today, 3);
  await db.client.update({ where: { id: followUpClient.id }, data: { nextFollowUpAt: dayNoon(inThreeDays) } });
  await syncAutoTasks();
  const reopenedFollowUp = await findAuto(`auto:followup:${followUpClient.id}`);
  check(reopenedFollowUp?.status === 'PENDIENTE' && reopenedFollowUp?.closedBy === null, 'FOLLOWUP cerrada por AUTO se reabre al reprogramar');

  // 6) PAYMENT_DUE auto-closes on COBRO and reopens on REVERSA
  const cobro = await db.payment.create({
    data: {
      quotationId: payOrder.id,
      kind: 'COBRO',
      amount: 1000,
      method: 'TRANSFERENCIA',
      paidAt: dayNoon(today),
    },
  });
  paymentIds.push(cobro.id);
  await syncAutoTasks();
  const closedPay = await findAuto(`auto:payment_due:${due.id}`);
  check(closedPay?.status === 'HECHA' && closedPay?.closedBy === 'AUTO', 'PAYMENT_DUE se cierra sola al cubrir con COBRO');

  const reversa = await db.payment.create({
    data: {
      quotationId: payOrder.id,
      kind: 'REVERSA',
      amount: 1000,
      method: 'TRANSFERENCIA',
      paidAt: dayNoon(today),
      reversesId: cobro.id,
      reason: 'Devolución bancaria',
    },
  });
  paymentIds.push(reversa.id);
  await syncAutoTasks();
  const reopenedPay = await findAuto(`auto:payment_due:${due.id}`);
  check(reopenedPay?.status === 'PENDIENTE' && reopenedPay?.closedBy === null, 'PAYMENT_DUE se reabre al revertir con REVERSA');

  // 7) Close remaining rules cleanly via state changes
  await db.quotation.update({ where: { id: draftQuote.id }, data: { status: 'ENVIADA' } });
  await db.quotation.update({ where: { id: expiringQuote.id }, data: { status: 'ACEPTADA' } });
  await db.quotation.update({ where: { id: portalQuote.id }, data: { status: 'ENVIADA' } });
  await db.quotation.update({ where: { id: distQuote.id }, data: { status: 'PRODUCCION' } });
  await db.warrantyCase.update({ where: { id: warrantyCase.id }, data: { scheduledFor: dayNoon(tomorrow), status: 'PROGRAMADO' } });
  await syncAutoTasks();
  check((await findAuto(`auto:draft:${draftQuote.id}`))?.status === 'HECHA', 'DRAFT se cierra sola al pasar a ENVIADA');
  check((await findAuto(`auto:expiring:${expiringQuote.id}`))?.status === 'HECHA', 'EXPIRING se cierra sola al pasar a ACEPTADA');
  check((await findAuto(`auto:portal_request:${portalQuote.id}`))?.status === 'HECHA', 'PORTAL_REQUEST se cierra sola al pasar a ENVIADA');
  check((await findAuto(`auto:distributor_approval:${distQuote.id}`))?.status === 'HECHA', 'DISTRIBUTOR_APPROVAL se cierra sola al pasar a PRODUCCION');
  check((await findAuto(`auto:warranty_open:${warrantyCase.id}`))?.status === 'HECHA', 'WARRANTY_OPEN se cierra sola al asignar scheduledFor');

  // 8) Manual cancellation sets closedBy='USER' and motor does NOT reopen/recreate
  const rCancel = await call(
    await patchTaskRoute(req('PATCH', `/api/tasks/${reopenedPay!.id}`, admin.cookie, { status: 'CANCELADA' }), {
      params: Promise.resolve({ id: reopenedPay!.id }),
    })
  );
  check(rCancel.status === 200 && rCancel.json.task.closedBy === 'USER', 'Cancelar tarea manual fija closedBy = USER');
  await syncAutoTasks();
  const afterCancel = await findAuto(`auto:payment_due:${due.id}`);
  check(afterCancel?.status === 'CANCELADA' && afterCancel?.closedBy === 'USER', 'syncAutoTasks NO reabre ni recrea tarea cancelada por USER');

  // 9) Toggling a rule off closes/omits its auto-task
  await call(
    await putSettingsRoute(req('PUT', '/api/settings', admin.cookie, { taskRuleFollowup: false }))
  );
  await syncAutoTasks();
  check((await findAuto(`auto:followup:${followUpClient.id}`))?.status === 'HECHA', 'Desactivar taskRuleFollowup cierra la tarea automática pendiente');

  // Re-enable rule and trigger via GET endpoints (/api/tasks, /summary, /agenda)
  await call(
    await putSettingsRoute(req('PUT', '/api/settings', admin.cookie, { taskRuleFollowup: true }))
  );
  const rList = await listTasksRoute(req('GET', '/api/tasks', admin.cookie));
  check(rList.status === 200, 'GET /api/tasks ejecuta syncAutoTasksQuietly y responde 200');
  check((await findAuto(`auto:followup:${followUpClient.id}`))?.status === 'PENDIENTE', 'GET /api/tasks reabre FOLLOWUP al reactivar la regla');

  const rSum = await summaryRoute(req('GET', '/api/tasks/summary?scope=all', admin.cookie));
  check(rSum.status === 200, 'GET /api/tasks/summary responde 200');
  const rAgenda = await agendaRoute(req('GET', '/api/agenda', admin.cookie));
  check(rAgenda.status === 200, 'GET /api/agenda responde 200');

  // Cleanup in strict FK order
  await db.task.deleteMany({ where: { autoKey: { not: null } } });
  await db.warrantyCase.deleteMany({ where: { id: { in: caseIds } } });
  await db.delivery.deleteMany({ where: { id: { in: deliveryIds } } });
  await db.payment.deleteMany({ where: { id: { in: paymentIds }, kind: 'REVERSA' } });
  await db.payment.deleteMany({ where: { id: { in: paymentIds }, kind: 'COBRO' } });
  await db.paymentDue.deleteMany({ where: { quotationId: { in: quotationIds } } });
  await db.quotation.deleteMany({ where: { id: { in: quotationIds } } });
  await db.interaction.deleteMany({ where: { clientId: { in: clientIds } } });
  await db.session.deleteMany({ where: { userId: { in: userIds } } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });
  await db.client.deleteMany({ where: { id: { in: clientIds } } });
  await db.auditLog.deleteMany({ where: { action: { in: ['TASKS_AUTO_SYNC', 'TASKS_AUTO_REASSIGNED'] } } });
  await db.settings.update({
    where: { id: 'default' },
    data: { taskDefaultUserId: null, taskSinceDay: null },
  });

  console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
