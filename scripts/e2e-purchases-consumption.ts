/* E2E: compras a proveedor y consumo real vs teórico en taller (#65).
   Verifica:
   - RBAC: 401 sin sesión, 403 TIENDA/CLIENTE/DISTRIBUIDOR en /api/purchases*.
   - Proveedores: alta, duplicado (409), edición y AuditLog.
   - Compras: folio consecutivo CMP-YYYY-NNNN, visibilidad en Calendario (solo ADMIN, con atraso),
     recepción con costo/cantidad real distinta al estimado, cancelación y bloqueo de edición (409).
   - Consumo en taller: cálculo teórico para pedido MUEBLE, captura por TIENDA (costos enmascarados),
     vista ADMIN con desviación real, pedido vendido congelado intacto y AuditLog.
   - Reportes ejecutivos: costVariance exacto para ADMIN y null para TIENDA.
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-purchases.db bun scripts/e2e-purchases-consumption.ts */
import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { GET as suppliersGet, POST as suppliersPost } from '@/app/api/purchases/suppliers/route';
import { PATCH as supplierPatch } from '@/app/api/purchases/suppliers/[id]/route';
import { GET as purchasesGet, POST as purchasesPost } from '@/app/api/purchases/route';
import { GET as purchaseGetById, PATCH as purchasePatch } from '@/app/api/purchases/[id]/route';
import { GET as consumptionGet, PUT as consumptionPut } from '@/app/api/quotations/[id]/consumption/route';
import { GET as calendarRoute } from '@/app/api/calendar/route';
import { GET as reportsRoute } from '@/app/api/reports/route';
import { addDaysIso, todayIsoDate } from '@/lib/tasks';
import { monthGridRange, type CalendarResponseDTO } from '@/lib/calendar-events';
import type { OrderConsumptionDTO, PurchaseDTO, SupplierDTO } from '@/lib/purchases';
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

const makeReq = (path: string, method: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

const stamp = Date.now();
const today = todayIsoDate();
const yesterday = addDaysIso(today, -1);
const [ty, tm] = today.split('-').map(Number);
const currentGrid = monthGridRange(ty, tm);

const userIds: string[] = [];
const clientIds: string[] = [];
const supplierIds: string[] = [];
const purchaseIds: string[] = [];
const quotationIds: string[] = [];
const materialIds: string[] = [];
const hardwareIds: string[] = [];
const furnitureIds: string[] = [];
const auditEntityIds: string[] = [];

async function main() {
  const makeUser = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR', label: string, idx: string) => {
    const runtimePwd = randomBytes(12).toString('base64url');
    const passwordHash = await hashPassword(runtimePwd);
    let clientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const c = await db.client.create({
        data: {
          name: `ZZ-CMP ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-6)}${idx}`,
        },
      });
      clientId = c.id;
      clientIds.push(c.id);
    }
    const u = await db.user.create({
      data: {
        name: `ZZ-CMP ${label}`,
        email: `zz-cmp-${label.toLowerCase()}-${stamp}-${idx}@test.local`,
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

  // ── 1) RBAC estricto en /api/purchases* ───────────────────────────────────
  check((await purchasesGet(makeReq('/api/purchases', 'GET', null))).status === 401, 'purchases GET sin sesión -> 401');
  check((await purchasesGet(makeReq('/api/purchases', 'GET', tienda.cookie))).status === 403, 'purchases GET TIENDA -> 403');
  check((await purchasesGet(makeReq('/api/purchases', 'GET', cliente.cookie))).status === 403, 'purchases GET CLIENTE -> 403');
  check((await purchasesGet(makeReq('/api/purchases', 'GET', dist.cookie))).status === 403, 'purchases GET DISTRIBUIDOR -> 403');
  check((await suppliersGet(makeReq('/api/purchases/suppliers', 'GET', tienda.cookie))).status === 403, 'suppliers GET TIENDA -> 403');
  check((await suppliersPost(makeReq('/api/purchases/suppliers', 'POST', tienda.cookie, { name: 'X' }))).status === 403, 'suppliers POST TIENDA -> 403');

  // ── 2) Proveedores CRUD + unicidad + AuditLog ─────────────────────────────
  const supName = `ZZ-CMP Maderas ${stamp}`;
  const supCreateRes = await suppliersPost(
    makeReq('/api/purchases/suppliers', 'POST', admin.cookie, {
      name: supName,
      contactName: 'Roberto Ruiz',
      phone: '3221234567',
    })
  );
  const supCreateJson = (await supCreateRes.json()) as { supplier: SupplierDTO };
  check(supCreateRes.status === 201 && supCreateJson.supplier.name === supName, 'ADMIN crea proveedor -> 201');
  const supplierId = supCreateJson.supplier.id;
  supplierIds.push(supplierId);
  auditEntityIds.push(supplierId);

  const supDupRes = await suppliersPost(
    makeReq('/api/purchases/suppliers', 'POST', admin.cookie, { name: supName })
  );
  check(supDupRes.status === 409, 'Proveedor duplicado -> 409');

  const supPatchRes = await supplierPatch(
    makeReq(`/api/purchases/suppliers/${supplierId}`, 'PATCH', admin.cookie, { phone: '3229998888' }),
    { params: Promise.resolve({ id: supplierId }) }
  );
  check(supPatchRes.status === 200, 'ADMIN actualiza proveedor -> 200');

  // ── 3) Catálogo mínimo + pedido MUEBLE congelado ──────────────────────────
  const mat = await db.material.create({
    data: {
      name: `ZZ-CMP Melamina ${stamp}`,
      type: 'TABLERO',
      sheetLength: 2440,
      sheetWidth: 1220,
      sheetCost: 900,
      edgeBandName: 'Blanco 1mm',
      edgeBandCostMl: 20,
    },
  });
  materialIds.push(mat.id);

  const hw = await db.hardware.create({
    data: {
      name: `ZZ-CMP Bisagra ${stamp}`,
      unit: 'Pieza',
      unitCost: 40,
    },
  });
  hardwareIds.push(hw.id);

  const furn = await db.furniture.create({
    data: {
      code: `ZZ-CMP-${String(stamp).slice(-5)}`,
      name: `Módulo prueba ${stamp}`,
      width: 800,
      height: 700,
      depth: 600,
      pieces: {
        create: [
          {
            name: 'Costado',
            qty: 2,
            length: 700,
            width: 600,
            materialId: mat.id,
            bandLong1: true,
          },
        ],
      },
      hardwareItems: {
        create: [{ hardwareId: hw.id, qty: 4 }],
      },
    },
  });
  furnitureIds.push(furn.id);

  const crmClient = await db.client.create({
    data: {
      name: `ZZ-CMP Cliente Pedido ${stamp}`,
      kind: 'PARTICULAR',
      phone: `55${String(stamp).slice(-6)}55`,
    },
  });
  clientIds.push(crmClient.id);

  const order = await db.quotation.create({
    data: {
      folio: `ZZ-CMP-Q-${stamp}`,
      orderCode: `PED-CMP-${String(stamp).slice(-5)}`,
      kind: 'MUEBLE',
      source: 'TIENDA',
      status: 'PRODUCCION',
      clientId: crmClient.id,
      clientName: crmClient.name,
      furnitureSale: 10000,
      totalWithIva: 11600,
      rev: 1,
      items: {
        create: [
          {
            furnitureId: furn.id,
            qty: 2,
            code: furn.code,
            name: furn.name,
            width: 800,
            height: 700,
            depth: 600,
            unitCost: 1500,
            unitPrice: 5000,
          },
        ],
      },
    },
  });
  quotationIds.push(order.id);
  auditEntityIds.push(order.id);

  // ── 4) Órdenes de compra: folio CMP, calendario ADMIN, recepción, cancelación ─
  const pCreateRes = await purchasesPost(
    makeReq('/api/purchases', 'POST', admin.cookie, {
      supplierId,
      quotationId: order.id,
      orderedDate: yesterday,
      expectedDate: yesterday,
      items: [
        {
          kind: 'TABLERO',
          materialId: mat.id,
          description: mat.name,
          unit: 'Hoja',
          estimatedQty: 2,
          estimatedUnitCost: 900,
        },
        {
          kind: 'HERRAJE',
          hardwareId: hw.id,
          description: hw.name,
          unit: 'Pieza',
          estimatedQty: 8,
          estimatedUnitCost: 40,
        },
      ],
    })
  );
  const p1 = ((await pCreateRes.json()) as { purchase: PurchaseDTO }).purchase;
  check(
    pCreateRes.status === 201 && /^CMP-\d{4}-\d{4}$/.test(p1.folio) && p1.estimatedTotal === 2120,
    'POST /api/purchases genera folio CMP-YYYY-NNNN y calcula estimado',
    `${p1.folio} est=${p1.estimatedTotal}`
  );
  purchaseIds.push(p1.id);
  auditEntityIds.push(p1.id);

  // Calendario: ADMIN ve COMPRA vencida, TIENDA no ve COMPRA
  const calAdmin = (await (
    await calendarRoute(makeReq(`/api/calendar?from=${currentGrid.from}&to=${currentGrid.to}`, 'GET', admin.cookie))
  ).json()) as CalendarResponseDTO;
  const calTienda = (await (
    await calendarRoute(makeReq(`/api/calendar?from=${currentGrid.from}&to=${currentGrid.to}`, 'GET', tienda.cookie))
  ).json()) as CalendarResponseDTO;

  const adminCmp = [...calAdmin.events, ...calAdmin.overdue].find((e) => e.kind === 'COMPRA' && e.id === `cmp-${p1.id}`);
  check(Boolean(adminCmp && adminCmp.overdue === true), 'Calendario ADMIN incluye COMPRA vencida');
  check(
    ![...calTienda.events, ...calTienda.overdue].some((e) => e.kind === 'COMPRA'),
    'Calendario TIENDA oculta eventos COMPRA'
  );

  // Recepción con cantidad y costo real distinto (2×950 + 10×45 = 2350 vs est 2120 -> +230)
  const pRecvRes = await purchasePatch(
    makeReq(`/api/purchases/${p1.id}`, 'PATCH', admin.cookie, {
      status: 'RECIBIDA',
      receivedDate: today,
      invoiceNumber: `FAC-${String(stamp).slice(-4)}`,
      items: [
        { id: p1.items[0].id, receivedQty: 2, actualUnitCost: 950 },
        { id: p1.items[1].id, receivedQty: 10, actualUnitCost: 45 },
      ],
    }),
    { params: Promise.resolve({ id: p1.id }) }
  );
  const pRecv = ((await pRecvRes.json()) as { purchase: PurchaseDTO }).purchase;
  check(
    pRecvRes.status === 200 && pRecv.status === 'RECIBIDA' && pRecv.actualTotal === 2350 && pRecv.variance === 230,
    'PATCH /api/purchases/[id] RECIBIDA calcula costo real y desviación',
    `actual=${pRecv.actualTotal} var=${pRecv.variance}`
  );

  check(
    (await purchaseGetById(makeReq(`/api/purchases/${p1.id}`, 'GET', admin.cookie), { params: Promise.resolve({ id: p1.id }) })).status === 200,
    'GET /api/purchases/[id] ADMIN -> 200'
  );

  // Segunda compra cancelada y protegida contra edición
  const p2Res = await purchasesPost(
    makeReq('/api/purchases', 'POST', admin.cookie, {
      supplierId,
      orderedDate: today,
      items: [{ kind: 'OTRO', description: 'Insumo extra', unit: 'Lote', estimatedQty: 1, estimatedUnitCost: 500 }],
    })
  );
  const p2 = ((await p2Res.json()) as { purchase: PurchaseDTO }).purchase;
  purchaseIds.push(p2.id);
  auditEntityIds.push(p2.id);
  const p2CancelRes = await purchasePatch(
    makeReq(`/api/purchases/${p2.id}`, 'PATCH', admin.cookie, { status: 'CANCELADA' }),
    { params: Promise.resolve({ id: p2.id }) }
  );
  check(p2CancelRes.status === 200, 'ADMIN cancela orden de compra -> 200');
  const p2EditRes = await purchasePatch(
    makeReq(`/api/purchases/${p2.id}`, 'PATCH', admin.cookie, { notes: 'no debe pasar' }),
    { params: Promise.resolve({ id: p2.id }) }
  );
  check(p2EditRes.status === 409, 'Compra cancelada bloquea edición -> 409');

  // ── 5) Consumo real vs teórico en taller ──────────────────────────────────
  check(
    (await consumptionGet(makeReq(`/api/quotations/${order.id}/consumption`, 'GET', cliente.cookie), { params: Promise.resolve({ id: order.id }) })).status === 403,
    'GET consumption CLIENTE -> 403'
  );
  check(
    (await consumptionGet(makeReq(`/api/quotations/${order.id}/consumption`, 'GET', dist.cookie), { params: Promise.resolve({ id: order.id }) })).status === 403,
    'GET consumption DISTRIBUIDOR -> 403'
  );

  const consInitial = (await (
    await consumptionGet(makeReq(`/api/quotations/${order.id}/consumption`, 'GET', admin.cookie), { params: Promise.resolve({ id: order.id }) })
  ).json()) as OrderConsumptionDTO;
  check(
    consInitial.theoretical.some((t) => t.kind === 'TABLERO' && t.materialId === mat.id) &&
      consInitial.theoretical.some((t) => t.kind === 'HERRAJE' && t.hardwareId === hw.id && t.theoreticalQty === 8),
    'GET consumption calcula despiece teórico desde snapshot'
  );

  // TIENDA captura consumo real (sobreconsumo: 2 hojas vs 1 teórica, 10 bisagras vs 8 teóricas)
  const consPutRes = await consumptionPut(
    makeReq(`/api/quotations/${order.id}/consumption`, 'PUT', tienda.cookie, {
      lines: [
        {
          kind: 'TABLERO',
          materialId: mat.id,
          description: mat.name,
          unit: 'Hoja',
          theoreticalQty: 1,
          actualQty: 2,
          notes: 'Merma por corte dañado',
        },
        {
          kind: 'HERRAJE',
          hardwareId: hw.id,
          description: hw.name,
          unit: 'Pieza',
          theoreticalQty: 8,
          actualQty: 10,
          notes: 'Reemplazo',
        },
      ],
    }),
    { params: Promise.resolve({ id: order.id }) }
  );
  const consTienda = (await consPutRes.json()) as OrderConsumptionDTO;
  check(
    consPutRes.status === 200 && consTienda.summary.showCosts === false && consTienda.summary.varianceCost === null && consTienda.summary.overrunCount === 2,
    'TIENDA guarda consumo real y recibe costos enmascarados'
  );

  // ADMIN ve costos exactos (teórico: 900 + 320 = 1220; real: 1800 + 400 = 2200; var = +980)
  const consAdmin = (await (
    await consumptionGet(makeReq(`/api/quotations/${order.id}/consumption`, 'GET', admin.cookie), { params: Promise.resolve({ id: order.id }) })
  ).json()) as OrderConsumptionDTO;
  check(
    consAdmin.summary.showCosts === true &&
      consAdmin.summary.totalTheoreticalCost === 1220 &&
      consAdmin.summary.totalActualCost === 2200 &&
      consAdmin.summary.varianceCost === 980,
    'ADMIN ve desviación de consumo exacta (teór 1220 vs real 2200 -> +980)',
    `var=${consAdmin.summary.varianceCost}`
  );

  // El pedido congelado NO cambió
  const frozenOrder = await db.quotation.findUnique({ where: { id: order.id } });
  check(
    frozenOrder?.furnitureSale === 10000 && frozenOrder.totalWithIva === 11600 && frozenOrder.rev === 1,
    'Guardar consumo NO altera precios ni revisión congelada del pedido'
  );

  // ── 6) Reportes ejecutivos incluyen desviaciones solo para ADMIN ──────────
  const repAdmin = (await (
    await reportsRoute(makeReq('/api/reports?period=month', 'GET', admin.cookie))
  ).json()) as ExecutiveReportDTO;
  const repTienda = (await (
    await reportsRoute(makeReq('/api/reports?period=month', 'GET', tienda.cookie))
  ).json()) as ExecutiveReportDTO;

  check(
    Boolean(
      repAdmin.costVariance &&
        repAdmin.costVariance.purchasesCount >= 1 &&
        repAdmin.costVariance.purchasesVariance === 230 &&
        repAdmin.costVariance.consumptionVariance === 980
    ),
    'Reportes ADMIN incluyen costVariance de compras (+230) y consumo (+980)',
    `pVar=${repAdmin.costVariance?.purchasesVariance} cVar=${repAdmin.costVariance?.consumptionVariance}`
  );
  check(repTienda.costVariance === null, 'Reportes TIENDA ocultan costVariance (null)');

  const auditCount = await db.auditLog.count({ where: { entityId: { in: auditEntityIds } } });
  check(auditCount >= 6, 'AuditLog registra proveedores, compras y consumo', `count=${auditCount}`);
}

main()
  .catch((e) => {
    failures++;
    console.error('ERROR INESPERADO:', e);
  })
  .finally(async () => {
    if (purchaseIds.length) await db.purchase.deleteMany({ where: { id: { in: purchaseIds } } }).catch(() => {});
    if (supplierIds.length) await db.supplier.deleteMany({ where: { id: { in: supplierIds } } }).catch(() => {});
    if (quotationIds.length) await db.quotation.deleteMany({ where: { id: { in: quotationIds } } }).catch(() => {});
    if (furnitureIds.length) await db.furniture.deleteMany({ where: { id: { in: furnitureIds } } }).catch(() => {});
    if (materialIds.length) await db.material.deleteMany({ where: { id: { in: materialIds } } }).catch(() => {});
    if (hardwareIds.length) await db.hardware.deleteMany({ where: { id: { in: hardwareIds } } }).catch(() => {});
    if (auditEntityIds.length) await db.auditLog.deleteMany({ where: { entityId: { in: auditEntityIds } } }).catch(() => {});
    if (userIds.length) await db.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    if (clientIds.length) await db.client.deleteMany({ where: { id: { in: clientIds } } }).catch(() => {});
    await db.$disconnect();
    console.log(`\nResultado: ${passed} ok, ${failures} fallos`);
    process.exit(failures > 0 ? 1 : 0);
  });
