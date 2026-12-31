/* Unit + E2E tests for order delay monitor, commitment dates, and FIFO queue.
   Run against temporary SQLite:
     DATABASE_URL=file:/tmp/ci-order-delays.db bun scripts/e2e-order-delays.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { businessInstant, businessParts } from '@/lib/business-time';
import {
  buildOrderDelayQueue,
  commitmentDateFor,
  firstActivePaymentDate,
  sortDelaysByUrgency,
  summarizeOrderDelays,
} from '@/lib/order-delays';
import { GET as listQuotationsRoute } from '@/app/api/quotations/route';
import { GET as dashboardRoute } from '@/app/api/dashboard/route';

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

const req = (method: string, path: string, cookie: string | null) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}) },
  });

async function call<T = Json>(res: Response): Promise<{ status: number; json: T }> {
  return { status: res.status, json: (await res.json().catch(() => ({}))) as T };
}

const stamp = Date.now();
const createdUserIds: string[] = [];
const createdQuotationIds: string[] = [];
let seededSettings = false;
let origCocinaDays: number | null = null;
let origMaquilaDays: number | null = null;

async function main() {
  /* ---------- 1. Unit tests ---------- */
  const settings = { deliveryDaysCocina: 30, deliveryDaysMaquila: 7 };
  const startBase = businessInstant(2026, 6, 1, 10, 0, 0);

  const cocinaDue = commitmentDateFor(
    { kind: 'MUEBLE', estimatedDeliveryAt: null, productionStartedAt: startBase, createdAt: startBase, payments: [] },
    settings
  );
  const cocinaParts = businessParts(cocinaDue.date);
  check(
    cocinaDue.isEstimated && cocinaParts.year === 2026 && cocinaParts.month === 7 && cocinaParts.day === 1,
    'MUEBLE usa deliveryDaysCocina (30d) cuando falta estimatedDeliveryAt'
  );

  const maquilaDue = commitmentDateFor(
    { kind: 'MAQUILA', estimatedDeliveryAt: null, productionStartedAt: startBase, createdAt: startBase, payments: [] },
    settings
  );
  const maquilaParts = businessParts(maquilaDue.date);
  check(
    maquilaDue.isEstimated && maquilaParts.year === 2026 && maquilaParts.month === 6 && maquilaParts.day === 8,
    'MAQUILA usa deliveryDaysMaquila (7d) cuando falta estimatedDeliveryAt'
  );

  const explicitDue = businessInstant(2026, 6, 15, 12, 0, 0);
  const overrideRes = commitmentDateFor(
    { kind: 'MUEBLE', estimatedDeliveryAt: explicitDue, productionStartedAt: startBase, createdAt: startBase, payments: [] },
    settings
  );
  check(!overrideRes.isEstimated && overrideRes.date.getTime() === explicitDue.getTime(), 'estimatedDeliveryAt explícita prevalece sobre el plazo');

  // Reversed COBRO must be ignored for both firstActivePaymentDate and balance
  const pRevId = 'p-rev-1';
  const payDateEarly = businessInstant(2026, 6, 2, 10, 0, 0);
  const payDateValid = businessInstant(2026, 6, 5, 10, 0, 0);
  const firstActive = firstActivePaymentDate([
    { id: pRevId, kind: 'COBRO', amount: 1000, paidAt: payDateEarly },
    { id: 'r1', kind: 'REVERSA', amount: 1000, paidAt: businessInstant(2026, 6, 3, 10, 0, 0), reversesId: pRevId },
    { id: 'p-ok', kind: 'COBRO', amount: 400, paidAt: payDateValid },
  ]);
  check(firstActive?.getTime() === payDateValid.getTime(), 'firstActivePaymentDate ignora cobros revertidos');

  // Mexico timezone boundary: 2026-06-11T03:00:00Z = June 10 21:00 MX (NOT overdue vs June 10 due date)
  const lateNightMx = new Date('2026-06-11T03:00:00.000Z');
  const dueJune10 = businessInstant(2026, 6, 10, 23, 59, 59);
  const tzQueue = buildOrderDelayQueue(
    [
      {
        id: 'tz-1',
        folio: 'COT-TZ',
        orderCode: 'PED-TZ',
        kind: 'MUEBLE',
        status: 'PRODUCCION',
        clientName: 'Cliente TZ',
        totalWithIva: 1000,
        distributorTotal: 650,
        estimatedDeliveryAt: dueJune10,
        productionStartedAt: startBase,
        createdAt: startBase,
        payments: [],
      },
    ],
    settings,
    lateNightMx
  );
  check(
    tzQueue.length === 1 && tzQueue[0].state === 'POR_VENCER' && tzQueue[0].daysLate === 0 && tzQueue[0].label === 'Vence hoy',
    'Respeta límite de día calendario en America/Mexico_City (sin desfase UTC)'
  );

  // Full FIFO queue, states, balance ignoring reversed COBRO, and urgency sorting
  const unitNow = businessInstant(2026, 6, 20, 12, 0, 0);
  const unitQueue = buildOrderDelayQueue(
    [
      {
        id: 'ord-3',
        folio: 'F3',
        orderCode: 'PED-3',
        kind: 'MUEBLE',
        status: 'PRODUCCION',
        clientName: 'Tres',
        totalWithIva: 2000,
        distributorTotal: 1300,
        estimatedDeliveryAt: businessInstant(2026, 6, 25, 23, 59, 59),
        productionStartedAt: businessInstant(2026, 6, 10, 10, 0, 0),
        createdAt: businessInstant(2026, 6, 10, 10, 0, 0),
        payments: [],
      },
      {
        id: 'ord-1',
        folio: 'F1',
        orderCode: 'PED-1',
        kind: 'MAQUILA',
        status: 'PRODUCCION',
        clientName: 'Uno',
        totalWithIva: 1000,
        distributorTotal: 650,
        estimatedDeliveryAt: null,
        createdAt: businessInstant(2026, 6, 1, 10, 0, 0),
        payments: [
          { id: 'c1', kind: 'COBRO', amount: 500, paidAt: businessInstant(2026, 6, 2, 10, 0, 0) },
          { id: 'rv1', kind: 'REVERSA', amount: 500, paidAt: businessInstant(2026, 6, 3, 10, 0, 0), reversesId: 'c1' },
          { id: 'c2', kind: 'COBRO', amount: 300, paidAt: businessInstant(2026, 6, 5, 10, 0, 0) },
        ],
      },
      {
        id: 'ord-2',
        folio: 'F2',
        orderCode: 'PED-2',
        kind: 'MUEBLE',
        status: 'TERMINADO',
        clientName: 'Dos',
        totalWithIva: 1500,
        distributorTotal: 975,
        estimatedDeliveryAt: businessInstant(2026, 6, 22, 23, 59, 59),
        productionStartedAt: businessInstant(2026, 6, 7, 10, 0, 0),
        createdAt: businessInstant(2026, 6, 7, 10, 0, 0),
        payments: [],
      },
      // Excluded orders
      {
        id: 'ord-delivered',
        folio: 'F4',
        orderCode: 'PED-4',
        kind: 'MUEBLE',
        status: 'ENTREGADA',
        clientName: 'Entregada',
        totalWithIva: 1000,
        distributorTotal: 650,
        createdAt: startBase,
      },
      {
        id: 'draft-1',
        folio: 'F5',
        orderCode: null,
        kind: 'MUEBLE',
        status: 'BORRADOR',
        clientName: 'Borrador',
        totalWithIva: 1000,
        distributorTotal: 650,
        createdAt: startBase,
      },
    ],
    settings,
    unitNow
  );
  check(
    unitQueue.map((x) => `${x.orderCode}:${x.queuePosition}:${x.state}`).join(',') ===
      'PED-1:1:ATRASADO,PED-2:2:POR_VENCER,PED-3:3:EN_TIEMPO',
    'buildOrderDelayQueue asigna cola FIFO y estados correctos excluyendo cerrados/borradores'
  );
  check(unitQueue[0].balance === 700 && unitQueue[0].daysLate === 8, 'Saldo y atraso ignoran el cobro revertido', `balance=${unitQueue[0].balance}, daysLate=${unitQueue[0].daysLate}`);
  const urgent = sortDelaysByUrgency(unitQueue);
  check(urgent[0].orderCode === 'PED-1' && urgent[1].orderCode === 'PED-2' && urgent[2].orderCode === 'PED-3', 'sortDelaysByUrgency ordena ATRASADO -> POR_VENCER -> EN_TIEMPO');
  const sum = summarizeOrderDelays(unitQueue);
  check(sum.totalOpen === 3 && sum.overdueCount === 1 && sum.dueSoonCount === 1 && sum.onTimeCount === 1, 'summarizeOrderDelays calcula contadores exactos');

  /* ---------- 2. API E2E tests ---------- */
  const existingSettings = await db.settings.findUnique({ where: { id: 'default' } });
  if (!existingSettings) {
    await db.settings.create({ data: { id: 'default', companyName: 'ZZ-E2E Delay Co', deliveryDaysCocina: 30, deliveryDaysMaquila: 7 } });
    seededSettings = true;
  } else {
    origCocinaDays = existingSettings.deliveryDaysCocina;
    origMaquilaDays = existingSettings.deliveryDaysMaquila;
    await db.settings.update({ where: { id: 'default' }, data: { deliveryDaysCocina: 30, deliveryDaysMaquila: 7 } });
  }

  const pwHash = await hashPassword('ClaveSegura123!');
  const admin = await db.user.create({
    data: {
      name: 'ZZ-E2E Admin Delay',
      email: `zz-e2e-del-admin-${stamp}@test.local`,
      passwordHash: pwHash,
      role: 'ADMIN',
    },
  });
  createdUserIds.push(admin.id);
  const adminCookie = `nahu_session=${await createSession({ id: admin.id, role: 'ADMIN', passwordHash: pwHash })}`;

  const now = new Date();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
  const daysAhead = (d: number) => new Date(now.getTime() + d * 86_400_000);

  // Order 1: overdue MAQUILA with early reversed payment + valid later payment (12 days ago + 7d = 5d late)
  const o1 = await db.quotation.create({
    data: {
      folio: `ZZ-DL1-${String(stamp).slice(-5)}`,
      orderCode: `ZZ-PD1-${String(stamp).slice(-5)}`,
      kind: 'MAQUILA',
      source: 'TIENDA',
      clientName: 'ZZ-E2E Delay Uno',
      finish: 'BLANCO',
      status: 'PRODUCCION',
      totalWithIva: 1000,
      distributorTotal: 650,
      createdAt: daysAgo(25),
      productionStartedAt: daysAgo(20),
    },
  });
  createdQuotationIds.push(o1.id);
  const pEarly = await db.payment.create({
    data: { quotationId: o1.id, kind: 'COBRO', amount: 500, method: 'EFECTIVO', paidAt: daysAgo(20) },
  });
  await db.payment.create({
    data: { quotationId: o1.id, kind: 'REVERSA', amount: 500, method: 'EFECTIVO', paidAt: daysAgo(19), reversesId: pEarly.id, reason: 'error' },
  });
  await db.payment.create({
    data: { quotationId: o1.id, kind: 'COBRO', amount: 300, method: 'TRANSFERENCIA', paidAt: daysAgo(12) },
  });

  // Order 2: due-soon MUEBLE with explicit tomorrow delivery
  const o2 = await db.quotation.create({
    data: {
      folio: `ZZ-DL2-${String(stamp).slice(-5)}`,
      orderCode: `ZZ-PD2-${String(stamp).slice(-5)}`,
      kind: 'MUEBLE',
      source: 'TIENDA',
      clientName: 'ZZ-E2E Delay Dos',
      finish: 'BLANCO',
      status: 'TERMINADO',
      totalWithIva: 2000,
      distributorTotal: 1300,
      createdAt: daysAgo(10),
      productionStartedAt: daysAgo(8),
      estimatedDeliveryAt: daysAhead(1),
    },
  });
  createdQuotationIds.push(o2.id);

  // Order 3: on-time MUEBLE
  const o3 = await db.quotation.create({
    data: {
      folio: `ZZ-DL3-${String(stamp).slice(-5)}`,
      orderCode: `ZZ-PD3-${String(stamp).slice(-5)}`,
      kind: 'MUEBLE',
      source: 'TIENDA',
      clientName: 'ZZ-E2E Delay Tres',
      finish: 'BLANCO',
      status: 'PRODUCCION',
      totalWithIva: 3000,
      distributorTotal: 1950,
      createdAt: daysAgo(2),
      productionStartedAt: daysAgo(1),
    },
  });
  createdQuotationIds.push(o3.id);

  const rQuotes = await call<Json[]>(await listQuotationsRoute(req('GET', '/api/quotations', adminCookie)));
  check(rQuotes.status === 200 && Array.isArray(rQuotes.json), 'GET /api/quotations responde 200', String(rQuotes.status));
  const byId = new Map(rQuotes.json.map((q) => [q.id as string, q]));
  const q1Delay = byId.get(o1.id)?.summary?.delay;
  const q2Delay = byId.get(o2.id)?.summary?.delay;
  const q3Delay = byId.get(o3.id)?.summary?.delay;
  check(
    q1Delay?.state === 'ATRASADO' && q1Delay?.queuePosition === 1 && q1Delay?.daysOpen >= 11,
    'GET /api/quotations devuelve delay ATRASADO y turno #1 para pedido maquila vencido'
  );
  check(q2Delay?.state === 'POR_VENCER' && q2Delay?.queuePosition === 2, 'GET /api/quotations devuelve POR_VENCER y turno #2');
  check(q3Delay?.state === 'EN_TIEMPO' && q3Delay?.queuePosition === 3, 'GET /api/quotations devuelve EN_TIEMPO y turno #3');

  const rDash = await call(await dashboardRoute(req('GET', '/api/dashboard', adminCookie)));
  const od = rDash.json.operations?.orderDelays;
  check(
    rDash.status === 200 &&
      od?.totalOpen === 3 &&
      od?.overdueCount === 1 &&
      od?.dueSoonCount === 1 &&
      od?.onTimeCount === 1 &&
      od?.top?.[0]?.quotationId === o1.id,
    'GET /api/dashboard devuelve operations.orderDelays con contadores y orden urgente'
  );
}

try {
  await main();
} finally {
  // Delete REVERSA payments before COBRO to respect SQLite self-FK
  await db.payment.deleteMany({ where: { quotationId: { in: createdQuotationIds }, kind: 'REVERSA' } }).catch(() => {});
  await db.payment.deleteMany({ where: { quotationId: { in: createdQuotationIds } } }).catch(() => {});
  await db.quotation.deleteMany({ where: { id: { in: createdQuotationIds } } }).catch(() => {});
  await db.session.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  if (seededSettings) {
    await db.settings.delete({ where: { id: 'default' } }).catch(() => {});
  } else if (origCocinaDays !== null && origMaquilaDays !== null) {
    await db.settings.update({
      where: { id: 'default' },
      data: { deliveryDaysCocina: origCocinaDays, deliveryDaysMaquila: origMaquilaDays },
    }).catch(() => {});
  }
  console.log('\nlimpieza: datos ZZ-E2E eliminados');
}

if (failures > 0) {
  console.error(`\n${failures} FALLO(S), ${passed} OK`);
  process.exit(1);
}
console.log(`\nE2E MONITOR DE ATRASOS COMPLETO — ${passed} verificaciones OK`);
