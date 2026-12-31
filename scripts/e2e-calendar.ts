/* E2E: calendario unificado derivado (#61).
   Verifica los 9 tipos de evento en hora de México, deduplicación de auto:followup,
   exclusión de PERDIDO/revertidos/ajustados/cubiertos, atrasos fuera de rango,
   aislamiento por rol TIENDA/ADMIN, RBAC portal y validación de query params.
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-calendar.db bun scripts/e2e-calendar.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { GET as calendarRoute } from '@/app/api/calendar/route';
import { addDaysIso, todayIsoDate } from '@/lib/tasks';
import { monthGridRange, shiftMonth, type CalendarResponseDTO } from '@/lib/calendar-events';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una base temporal (DATABASE_URL=file:/tmp/copia.db)');
  process.exit(2);
}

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

const req = (path: string, cookie: string | null) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method: 'GET',
    headers: cookie ? { cookie } : {},
  });

async function call<T = CalendarResponseDTO>(res: Response): Promise<{ status: number; json: T }> {
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}

const dayNoon = (iso: string) => new Date(`${iso}T12:00:00.000Z`);

const stamp = Date.now();
const today = todayIsoDate();
const [ty, tm] = today.split('-').map(Number);
const currentGrid = monthGridRange(ty, tm);
const nextMonth = shiftMonth(ty, tm, 1);
const nextGrid = monthGridRange(nextMonth.year, nextMonth.month);

const userIds: string[] = [];
const clientIds: string[] = [];
const taskIds: string[] = [];
const quotationIds: string[] = [];
const deliveryIds: string[] = [];
const caseIds: string[] = [];
const paymentIds: string[] = [];

async function main() {
  await db.settings.upsert({
    where: { id: 'default' },
    update: { deliveryDaysCocina: 10, deliveryDaysMaquila: 5 },
    create: { id: 'default', deliveryDaysCocina: 10, deliveryDaysMaquila: 5 },
  });

  const makeUser = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR', label: string, idx: string) => {
    const passwordHash = await hashPassword('ClaveSegura123!');
    let clientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const c = await db.client.create({
        data: {
          name: `ZZ-CAL ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-6)}${idx}`,
        },
      });
      clientId = c.id;
      clientIds.push(c.id);
    }
    const u = await db.user.create({
      data: {
        name: `ZZ-CAL ${label}`,
        email: `zz-cal-${label.toLowerCase()}-${stamp}-${idx}@test.local`,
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

  // 1) RBAC checks
  check((await calendarRoute(req('/api/calendar', null))).status === 401, 'GET /api/calendar sin sesión devuelve 401');
  check((await calendarRoute(req('/api/calendar', cliente.cookie))).status === 403, 'GET /api/calendar como CLIENTE devuelve 403');
  check((await calendarRoute(req('/api/calendar', dist.cookie))).status === 403, 'GET /api/calendar como DISTRIBUIDOR devuelve 403');

  // 2) Query validation checks
  check((await calendarRoute(req('/api/calendar?from=bad&to=2026-12-31', admin.cookie))).status === 400, 'from inválido devuelve 400');
  check((await calendarRoute(req('/api/calendar?from=2026-12-31&to=2026-12-01', admin.cookie))).status === 400, 'rango invertido devuelve 400');
  check((await calendarRoute(req('/api/calendar?from=2025-01-01&to=2026-12-31', admin.cookie))).status === 400, 'rango > 400 días devuelve 400');

  // 3) Seed all 9 event types + negative cases
  const activeClient = await db.client.create({
    data: {
      name: `ZZ-CAL Active ${stamp}`,
      stage: 'NEGOCIACION',
      nextFollowUpAt: dayNoon(today),
      ownerId: tiendaA.user.id,
    },
  });
  clientIds.push(activeClient.id);

  const lostClient = await db.client.create({
    data: {
      name: `ZZ-CAL Lost ${stamp}`,
      stage: 'PERDIDO',
      nextFollowUpAt: dayNoon(today),
    },
  });
  clientIds.push(lostClient.id);

  // Manual task assigned to tiendaA (should NOT be visible to tiendaB)
  const manualTask = await db.task.create({
    data: {
      title: `ZZ-CAL Tarea A ${stamp}`,
      type: 'GENERAL',
      priority: 'ALTA',
      status: 'PENDIENTE',
      dueDate: today,
      dueTime: '10:30',
      assigneeId: tiendaA.user.id,
      assigneeName: tiendaA.user.name,
      createdById: admin.user.id,
      createdByName: admin.user.name,
      clientId: activeClient.id,
    },
  });
  taskIds.push(manualTask.id);

  // Overdue task in previous month (40 days ago)
  const overdueDate = addDaysIso(today, -40);
  const overdueTask = await db.task.create({
    data: {
      title: `ZZ-CAL Overdue ${stamp}`,
      type: 'LLAMADA',
      priority: 'URGENTE',
      status: 'PENDIENTE',
      dueDate: overdueDate,
      assigneeId: tiendaA.user.id,
      assigneeName: tiendaA.user.name,
      createdById: admin.user.id,
      createdByName: admin.user.name,
    },
  });
  taskIds.push(overdueTask.id);

  // COTIZACION_VENCE
  const expQuote = await db.quotation.create({
    data: {
      folio: `ZZ-CAL-EXP-${stamp}`,
      source: 'TIENDA',
      status: 'ENVIADA',
      clientId: activeClient.id,
      clientName: activeClient.name,
      validUntil: dayNoon(today),
      totalWithIva: 15000,
    },
  });
  quotationIds.push(expQuote.id);

  // PEDIDO_ENTRADA + ENTREGA_COMPROMISO (fallback lead time when estimatedDeliveryAt is null)
  const orderStartDay = addDaysIso(today, -2);
  const order = await db.quotation.create({
    data: {
      folio: `ZZ-CAL-ORD-${stamp}`,
      orderCode: `PED-CAL-${stamp}`,
      kind: 'MUEBLE',
      source: 'TIENDA',
      status: 'PRODUCCION',
      clientId: activeClient.id,
      clientName: activeClient.name,
      productionStartedAt: dayNoon(orderStartDay),
      estimatedDeliveryAt: null,
      totalWithIva: 20000,
    },
  });
  quotationIds.push(order.id);
  const expectedCommitmentDay = addDaysIso(today, 10); // first active COBRO is paidAt today

  // VENCIMIENTO_PAGO (1 unpaid due, 1 covered due)
  const dueCovered = await db.paymentDue.create({
    data: {
      quotationId: order.id,
      dueDate: dayNoon(addDaysIso(today, -1)),
      amount: 5000,
      note: 'Anticipo cubierto',
    },
  });
  const dueOpen = await db.paymentDue.create({
    data: {
      quotationId: order.id,
      dueDate: dayNoon(today),
      amount: 8000,
      note: 'Segundo pago',
    },
  });

  // PAGO: active COBRO covers dueCovered; reversed COBRO must NOT appear
  const activePay = await db.payment.create({
    data: {
      quotationId: order.id,
      kind: 'COBRO',
      amount: 5000,
      method: 'TRANSFERENCIA',
      paidAt: dayNoon(today),
    },
  });
  paymentIds.push(activePay.id);

  const reversedPay = await db.payment.create({
    data: {
      quotationId: order.id,
      kind: 'COBRO',
      amount: 1234,
      method: 'EFECTIVO',
      paidAt: dayNoon(today),
    },
  });
  paymentIds.push(reversedPay.id);

  const reversalPay = await db.payment.create({
    data: {
      quotationId: order.id,
      kind: 'REVERSA',
      amount: 1234,
      method: 'EFECTIVO',
      paidAt: dayNoon(today),
      reversesId: reversedPay.id,
      reason: 'Error captura',
    },
  });
  paymentIds.push(reversalPay.id);

  // ENTREGA_REALIZADA: active ENTREGA included; adjusted ENTREGA excluded
  const activeDelivery = await db.delivery.create({
    data: {
      quotationId: order.id,
      kind: 'ENTREGA',
      deliveredAt: dayNoon(today),
      orderRev: 1,
      mode: 'DOMICILIO',
      receiverName: 'Juan Pérez',
    },
  });
  deliveryIds.push(activeDelivery.id);

  const adjustedDelivery = await db.delivery.create({
    data: {
      quotationId: order.id,
      kind: 'ENTREGA',
      deliveredAt: dayNoon(today),
      orderRev: 1,
      mode: 'TALLER',
    },
  });
  deliveryIds.push(adjustedDelivery.id);

  const adjustment = await db.delivery.create({
    data: {
      quotationId: order.id,
      kind: 'AJUSTE',
      adjustsId: adjustedDelivery.id,
      deliveredAt: dayNoon(today),
      orderRev: 1,
      mode: 'TALLER',
      reason: 'Devolución',
    },
  });
  deliveryIds.push(adjustment.id);

  // POSVENTA
  const warrantyCase = await db.warrantyCase.create({
    data: {
      quotationId: order.id,
      number: 1,
      deliveryId: activeDelivery.id,
      orderRev: 1,
      lineKey: 'line-1',
      lineLabel: 'Alacena',
      qty: 1,
      problem: 'Bisagra suelta',
      occurredAt: dayNoon(today),
      status: 'PROGRAMADO',
      scheduledFor: dayNoon(today),
      scheduleNote: 'Visita 11:00',
    },
  });
  caseIds.push(warrantyCase.id);

  // Ensure calendar query covers expectedCommitmentDay if it spills past currentGrid
  const queryFrom = currentGrid.from;
  const queryTo = expectedCommitmentDay > currentGrid.to ? expectedCommitmentDay : currentGrid.to;

  // 4) Fetch calendar as ADMIN (triggers syncAutoTasksQuietly, creating auto:followup:${activeClient.id})
  const rAdmin = await call(
    await calendarRoute(req(`/api/calendar?from=${queryFrom}&to=${queryTo}`, admin.cookie))
  );
  check(rAdmin.status === 200, 'GET /api/calendar como ADMIN devuelve 200');
  const events = rAdmin.json.events;

  const hasId = (id: string) => events.some((e) => e.id === id);

  // All 9 kinds present
  check(hasId(`task-${manualTask.id}`), '1. TAREA manual aparece en el calendario');
  check(hasId(`seg-${activeClient.id}`), '2. SEGUIMIENTO activo aparece en el calendario');
  check(!hasId(`seg-${lostClient.id}`), 'Cliente PERDIDO NO aparece en SEGUIMIENTO');
  const autoFollowUpTask = await db.task.findUnique({ where: { autoKey: `auto:followup:${activeClient.id}` } });
  check(
    Boolean(autoFollowUpTask) && !hasId(`task-${autoFollowUpTask!.id}`),
    'auto:followup existe en BD y NO se duplica visualmente con SEGUIMIENTO el mismo día'
  );
  check(hasId(`qexp-${expQuote.id}`), '3. COTIZACION_VENCE aparece en el calendario');
  check(
    events.some((e) => e.id === `ped-in-${order.id}` && e.date === orderStartDay),
    '4. PEDIDO_ENTRADA aparece en la fecha de entrada a producción'
  );
  check(
    events.some((e) => e.id === `ent-due-${order.id}` && e.date === expectedCommitmentDay),
    '5. ENTREGA_COMPROMISO usa plazo de order-delays.ts cuando falta estimatedDeliveryAt',
    expectedCommitmentDay
  );
  check(hasId(`due-${dueOpen.id}`), '6. VENCIMIENTO_PAGO con saldo aparece');
  check(!hasId(`due-${dueCovered.id}`), 'VENCIMIENTO_PAGO cubierto NO aparece');
  check(hasId(`pay-${activePay.id}`), '7. PAGO activo aparece');
  check(!hasId(`pay-${reversedPay.id}`), 'PAGO revertido NO aparece');
  check(hasId(`del-${activeDelivery.id}`), '8. ENTREGA_REALIZADA activa aparece');
  check(!hasId(`del-${adjustedDelivery.id}`), 'ENTREGA_REALIZADA ajustada NO aparece');
  check(hasId(`pos-${warrantyCase.id}`), '9. POSVENTA programada aparece');

  // 5) TIENDA isolation: tiendaB must NOT see tiendaA's task
  const rTiendaB = await call(
    await calendarRoute(req(`/api/calendar?from=${queryFrom}&to=${queryTo}`, tiendaB.cookie))
  );
  check(rTiendaB.status === 200, 'GET /api/calendar como TIENDA devuelve 200');
  check(!rTiendaB.json.events.some((e) => e.id === `task-${manualTask.id}`), 'tiendaB NO ve tarea manual de tiendaA');
  check(!rTiendaB.json.overdue.some((e) => e.id === `task-${overdueTask.id}`), 'tiendaB NO ve atrasada de tiendaA');

  const rTiendaA = await call(
    await calendarRoute(req(`/api/calendar?from=${queryFrom}&to=${queryTo}`, tiendaA.cookie))
  );
  check(rTiendaA.json.events.some((e) => e.id === `task-${manualTask.id}`), 'tiendaA SÍ ve su tarea manual');

  // 6) Querying future month STILL includes overdue items in `overdue`
  const rFuture = await call(
    await calendarRoute(req(`/api/calendar?from=${nextGrid.from}&to=${nextGrid.to}`, admin.cookie))
  );
  check(
    rFuture.json.overdue.some((e) => e.id === `task-${overdueTask.id}`),
    'Consultar mes futuro sigue reportando atrasos en overdue'
  );

  // Cleanup in strict FK order
  await db.task.deleteMany({ where: { OR: [{ id: { in: taskIds } }, { autoKey: { not: null } }] } });
  await db.warrantyCase.deleteMany({ where: { id: { in: caseIds } } });
  await db.delivery.deleteMany({ where: { id: { in: deliveryIds }, kind: 'AJUSTE' } });
  await db.delivery.deleteMany({ where: { id: { in: deliveryIds }, kind: 'ENTREGA' } });
  await db.payment.deleteMany({ where: { id: { in: paymentIds }, kind: 'REVERSA' } });
  await db.payment.deleteMany({ where: { id: { in: paymentIds }, kind: 'COBRO' } });
  await db.paymentDue.deleteMany({ where: { quotationId: { in: quotationIds } } });
  await db.quotation.deleteMany({ where: { id: { in: quotationIds } } });
  await db.session.deleteMany({ where: { userId: { in: userIds } } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });
  await db.client.deleteMany({ where: { id: { in: clientIds } } });
  await db.auditLog.deleteMany({ where: { action: { in: ['TASKS_AUTO_SYNC', 'TASKS_AUTO_REASSIGNED'] } } });
  await db.settings.update({ where: { id: 'default' }, data: { taskSinceDay: null, taskDefaultUserId: null } });

  console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
