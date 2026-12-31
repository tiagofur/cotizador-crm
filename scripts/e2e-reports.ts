/* E2E: reportes ejecutivos del negocio (#62).
   Cubre los 5 bloques (ventas por línea, márgenes brutos, conversión, cartera y operación),
   visibilidad de costos ADMIN vs TIENDA, consistencia con /api/payments/report,
   exportación Excel de 5 hojas con fflate, RBAC y validaciones.
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-reports.db bun scripts/e2e-reports.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { GET as reportsRoute } from '@/app/api/reports/route';
import { GET as exportRoute } from '@/app/api/reports/export/route';
import { GET as paymentReportRoute } from '@/app/api/payments/report/route';
import { readXlsx } from '@/lib/server/xlsx';
import { addDaysIso, todayIsoDate } from '@/lib/tasks';
import type { ExecutiveReportDTO } from '@/lib/reports';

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

const dayNoon = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const round = (n: number) => Math.round(n * 100) / 100;

const stamp = Date.now();
const today = todayIsoDate();

const userIds: string[] = [];
const clientIds: string[] = [];
const quotationIds: string[] = [];
const deliveryIds: string[] = [];
const caseIds: string[] = [];
const workIds: string[] = [];
const paymentIds: string[] = [];

async function main() {
  const makeUser = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR', label: string, idx: string) => {
    const passwordHash = await hashPassword('ClaveSegura123!');
    let clientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const c = await db.client.create({
        data: {
          name: `ZZ-REP ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-6)}${idx}`,
        },
      });
      clientId = c.id;
      clientIds.push(c.id);
    }
    const u = await db.user.create({
      data: {
        name: `ZZ-REP ${label}`,
        email: `zz-rep-${label.toLowerCase()}-${stamp}-${idx}@test.local`,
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
  const tienda = await makeUser('TIENDA', 'Tienda', '02');
  const cliente = await makeUser('CLIENTE', 'Cliente', '03');
  const dist = await makeUser('DISTRIBUIDOR', 'Dist', '04');

  try {
    // 1) RBAC & validation
    check((await reportsRoute(req('/api/reports', null))).status === 401, 'GET /api/reports sin sesión devuelve 401');
    check((await reportsRoute(req('/api/reports', cliente.cookie))).status === 403, 'GET /api/reports como CLIENTE devuelve 403');
    check((await reportsRoute(req('/api/reports', dist.cookie))).status === 403, 'GET /api/reports como DISTRIBUIDOR devuelve 403');
    check((await exportRoute(req('/api/reports/export', cliente.cookie))).status === 403, 'GET /api/reports/export como CLIENTE devuelve 403');
    check((await reportsRoute(req('/api/reports?period=decade', admin.cookie))).status === 400, 'period inválido devuelve 400');

    // 2) Seed 3 business lines + 1 quote + payments (with reversal) + due + partial delivery + warranty
    const qCocina = await db.quotation.create({
      data: {
        folio: `ZZ-REP-COC-${stamp}`,
        orderCode: `PED-RC-${stamp}`,
        kind: 'MUEBLE',
        source: 'TIENDA',
        status: 'PRODUCCION',
        clientName: `ZZ-REP Cocina ${stamp}`,
        furnitureCost: 4000,
        countertopCost: 1000,
        furnitureSale: 8000,
        countertopSale: 2000,
        ivaAmount: 1600,
        totalWithIva: 11600,
        estimatedDeliveryAt: dayNoon(addDaysIso(today, -3)), // delayed
        items: {
          create: [{ qty: 4, code: 'MOD-1', name: 'Gabinete', unitCost: 1000, unitPrice: 2000 }],
        },
      },
    });
    quotationIds.push(qCocina.id);

    const qMaquila = await db.quotation.create({
      data: {
        folio: `ZZ-REP-MAQ-${stamp}`,
        orderCode: `PED-RM-${stamp}`,
        kind: 'MAQUILA',
        source: 'TIENDA',
        status: 'ENTREGADA',
        clientName: `ZZ-REP Maquila ${stamp}`,
        materialsTotal: 3000,
        servicesTotal: 2000,
        ivaAmount: 800,
        totalWithIva: 5800,
      },
    });
    quotationIds.push(qMaquila.id);

    const qDist = await db.quotation.create({
      data: {
        folio: `ZZ-REP-DIS-${stamp}`,
        orderCode: `PED-RD-${stamp}`,
        kind: 'MUEBLE',
        source: 'DISTRIBUIDOR',
        status: 'TERMINADO',
        submittedAt: dayNoon(today),
        clientId: dist.clientId,
        clientName: 'ZZ-REP Cliente Final',
        furnitureCost: 3000,
        totalWithIva: 10000,
        ivaAmount: 1379.31,
        distributorIva: 1103.45,
        distributorTotal: 8000,
      },
    });
    quotationIds.push(qDist.id);

    const qSent = await db.quotation.create({
      data: {
        folio: `ZZ-REP-ENV-${stamp}`,
        kind: 'MUEBLE',
        source: 'TIENDA',
        status: 'ENVIADA',
        clientName: `ZZ-REP Enviada ${stamp}`,
        totalWithIva: 7500,
      },
    });
    quotationIds.push(qSent.id);

    // Payments: 5000 COBRO + 2000 COBRO + 2000 REVERSA => net 5000
    const p1 = await db.payment.create({
      data: { quotationId: qCocina.id, kind: 'COBRO', amount: 5000, method: 'TRANSFERENCIA', paidAt: dayNoon(today) },
    });
    paymentIds.push(p1.id);
    const p2 = await db.payment.create({
      data: { quotationId: qCocina.id, kind: 'COBRO', amount: 2000, method: 'EFECTIVO', paidAt: dayNoon(today) },
    });
    paymentIds.push(p2.id);
    const p2Rev = await db.payment.create({
      data: { quotationId: qCocina.id, kind: 'REVERSA', amount: 2000, method: 'EFECTIVO', paidAt: dayNoon(today), reversesId: p2.id, reason: 'Duplicado' },
    });
    paymentIds.push(p2Rev.id);

    // Overdue due on qCocina (total 11600, collected 5000 => pending 6600; due 7000 yesterday => 2000 overdue)
    await db.paymentDue.create({
      data: { quotationId: qCocina.id, dueDate: dayNoon(addDaysIso(today, -1)), amount: 7000, note: 'Anticipo' },
    });

    // Partial delivery (1 of 4 units delivered => 3 pending)
    const del = await db.delivery.create({
      data: {
        quotationId: qCocina.id,
        kind: 'ENTREGA',
        deliveredAt: dayNoon(today),
        orderRev: 1,
        mode: 'TALLER',
        lines: { create: [{ lineKey: 'M:MOD-1', label: 'MOD-1 · Gabinete', qty: 1 }] },
      },
    });
    deliveryIds.push(del.id);

    // Warranty case + active corrective work (350) + voided corrective work (999)
    const wc = await db.warrantyCase.create({
      data: {
        quotationId: qCocina.id,
        number: 1,
        deliveryId: del.id,
        orderRev: 1,
        lineKey: 'M:MOD-1',
        lineLabel: 'MOD-1 · Gabinete',
        qty: 1,
        problem: 'Rayón en puerta',
        occurredAt: dayNoon(today),
        status: 'ABIERTO',
      },
    });
    caseIds.push(wc.id);

    const wActive = await db.correctiveWork.create({
      data: { caseId: wc.id, kind: 'REPARACION', qty: 1, internalCost: 350, note: 'Retoque' },
    });
    workIds.push(wActive.id);

    const wVoid = await db.correctiveWork.create({
      data: { caseId: wc.id, kind: 'REPOSICION', qty: 1, internalCost: 999, voidedAt: dayNoon(today), voidReason: 'Anulado' },
    });
    workIds.push(wVoid.id);

    // 3) Fetch as ADMIN (showCosts: true)
    const rAdminRes = await reportsRoute(req('/api/reports?period=all', admin.cookie));
    check(rAdminRes.status === 200, 'GET /api/reports?period=all como ADMIN responde 200');
    const rAdmin = (await rAdminRes.json()) as ExecutiveReportDTO;

    check(rAdmin.showCosts === true && rAdmin.margins !== null, 'ADMIN ve márgenes y costos');
    const byLine = Object.fromEntries(rAdmin.sales.byLine.map((l) => [l.line, l]));
    check(
      byLine.COCINAS.ordersCount >= 1 && byLine.MAQUILA.ordersCount >= 1 && byLine.DISTRIBUIDORES.ordersCount >= 1,
      'las 3 líneas (Cocinas, Maquila, Distribuidores) están separadas'
    );
    check(rAdmin.conversion.totalQuotations >= 4 && rAdmin.conversion.convertedOrders >= 3, 'conversión contabiliza cotizaciones y pedidos');
    check(
      rAdmin.operations.delayedOrdersCount >= 1 &&
        rAdmin.operations.partialDeliveriesCount >= 1 &&
        rAdmin.operations.pendingDeliveryUnits >= 3,
      'operación reporta atrasos, entregas parciales y unidades pendientes'
    );
    check(
      rAdmin.operations.correctiveInternalCost !== null && rAdmin.operations.correctiveInternalCost >= 350 && rAdmin.operations.correctiveInternalCost < 999,
      'costo interno correctivo suma trabajos activos y excluye anulados',
      String(rAdmin.operations.correctiveInternalCost)
    );

    // Cashflow matches /api/payments/report to the cent
    const payRepRes = await paymentReportRoute(req('/api/payments/report', admin.cookie));
    const payRep = (await payRepRes.json()) as { totals: { net: number; collected: number; reversed: number } };
    check(
      round(rAdmin.receivables.periodCashflow.totals.net) === round(payRep.totals.net) &&
        round(rAdmin.receivables.periodCashflow.totals.reversed) === round(payRep.totals.reversed),
      'flujo de cobros coincide al centavo con /api/payments/report',
      `${rAdmin.receivables.periodCashflow.totals.net} == ${payRep.totals.net}`
    );

    // 4) Fetch as TIENDA (showCosts: false)
    const rTiendaRes = await reportsRoute(req('/api/reports?period=all', tienda.cookie));
    check(rTiendaRes.status === 200, 'GET /api/reports?period=all como TIENDA responde 200');
    const rTienda = (await rTiendaRes.json()) as ExecutiveReportDTO;
    check(
      rTienda.showCosts === false && rTienda.margins === null && rTienda.operations.correctiveInternalCost === null,
      'TIENDA NO ve costos directos, márgenes brutos ni costo interno correctivo'
    );

    // 5) Excel export (ADMIN 5 sheets + TIENDA omits cost/margin columns)
    const xAdmin = await exportRoute(req('/api/reports/export?period=all', admin.cookie));
    check(
      xAdmin.status === 200 && (xAdmin.headers.get('content-type') ?? '').includes('spreadsheetml'),
      'GET /api/reports/export devuelve 200 xlsx'
    );
    const wbAdmin = readXlsx(new Uint8Array(await xAdmin.arrayBuffer()));
    check(
      wbAdmin.sheetNames.join(',') === 'RESUMEN,VENTAS_LINEA,CONVERSION,CARTERA,OPERACION',
      'el Excel ejecutivo trae las 5 hojas esperadas',
      wbAdmin.sheetNames.join(',')
    );
    check(
      wbAdmin.sheets.VENTAS_LINEA.rows[0].includes('Costo directo'),
      'el Excel de ADMIN incluye columnas de costos y márgenes'
    );

    const xTienda = await exportRoute(req('/api/reports/export?period=all', tienda.cookie));
    const wbTienda = readXlsx(new Uint8Array(await xTienda.arrayBuffer()));
    check(
      !wbTienda.sheets.VENTAS_LINEA.rows[0].includes('Costo directo'),
      'el Excel de TIENDA oculta columnas de costos y márgenes'
    );
  } finally {
    await db.correctiveWork.deleteMany({ where: { id: { in: workIds } } });
    await db.warrantyCase.deleteMany({ where: { id: { in: caseIds } } });
    await db.delivery.deleteMany({ where: { id: { in: deliveryIds } } });
    await db.payment.deleteMany({ where: { id: { in: paymentIds }, kind: 'REVERSA' } });
    await db.payment.deleteMany({ where: { id: { in: paymentIds }, kind: 'COBRO' } });
    await db.paymentDue.deleteMany({ where: { quotationId: { in: quotationIds } } });
    await db.quotation.deleteMany({ where: { id: { in: quotationIds } } });
    await db.session.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.client.deleteMany({ where: { id: { in: clientIds } } });
  }

  console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
  process.exit(failures > 0 ? 1 : 0);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
