/* Unit + E2E tests for TIENDA discount cap and ADMIN approval workflow.
   Run against temporary SQLite:
     DATABASE_URL=file:/tmp/ci-discount-approval.db bun scripts/e2e-discount-approval.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import {
  exceedsTiendaDiscountCap,
  isDiscountApprovalBlocked,
  normalizeDiscountPercent,
  resolveDiscountApprovalOnSave,
} from '@/lib/discount-rules';
import { PUT as putSettings } from '@/app/api/settings/route';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PATCH as patchQuotation, PUT as putQuotation } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { GET as pdfRoute } from '@/app/api/quotations/[id]/pdf/route';
import { POST as discountApprovalRoute } from '@/app/api/quotations/[id]/discount-approval/route';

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

const stamp = Date.now();
const createdUserIds: string[] = [];
const createdQuotationIds: string[] = [];
let createdFurnitureId: string | null = null;
let createdMaterialId: string | null = null;
let seededSettings = false;
let origCap: number | null = null;

async function main() {
  /* ---------- 1. Unit tests ---------- */
  check(normalizeDiscountPercent(-0.1) === 0 && normalizeDiscountPercent('bad') === 0, 'normalizeDiscountPercent limpia negativos e inválidos');
  check(normalizeDiscountPercent(0.95) === 0.9 && normalizeDiscountPercent(0.125) === 0.125, 'normalizeDiscountPercent acota a [0, 0.9] y conserva 4 decimales');
  check(exceedsTiendaDiscountCap(0.11, 0.1) && !exceedsTiendaDiscountCap(0.1, 0.1), 'exceedsTiendaDiscountCap distingue límite exacto');
  check(
    isDiscountApprovalBlocked({ discountApproval: 'PENDIENTE' }) &&
      isDiscountApprovalBlocked({ discountApproval: 'RECHAZADO' }) &&
      !isDiscountApprovalBlocked({ discountApproval: 'APROBADO' }) &&
      !isDiscountApprovalBlocked({ discountApproval: null }),
    'isDiscountApprovalBlocked solo bloquea PENDIENTE y RECHAZADO'
  );
  const adminRes = resolveDiscountApprovalOnSave({ role: 'ADMIN', source: 'TIENDA', discountPercent: 0.3, maxTiendaDiscountPercent: 0.1, actorName: 'Admin' });
  check(adminRes.discountApproval === null && !adminRes.forceDraft, 'ADMIN nunca queda bloqueado por tope');
  const tiendaOver = resolveDiscountApprovalOnSave({ role: 'TIENDA', source: 'TIENDA', discountPercent: 0.2, maxTiendaDiscountPercent: 0.1, actorName: 'Ana' });
  check(tiendaOver.discountApproval === 'PENDIENTE' && tiendaOver.forceDraft && tiendaOver.discountApprovalRequestedBy === 'Ana', 'TIENDA arriba del tope queda PENDIENTE y fuerza BORRADOR');
  const tiendaKeep = resolveDiscountApprovalOnSave({
    role: 'TIENDA',
    source: 'TIENDA',
    discountPercent: 0.18,
    maxTiendaDiscountPercent: 0.1,
    actorName: 'Ana',
    prev: { discountPercent: 0.2, discountApproval: 'APROBADO', discountApprovalRequestedBy: 'Ana', discountApprovalBy: 'Admin', discountApprovalAt: new Date(), discountApprovalNote: 'ok' },
  });
  check(tiendaKeep.discountApproval === 'APROBADO' && !tiendaKeep.forceDraft, 'TIENDA conserva aprobación previa si no sube el descuento');
  const distRes = resolveDiscountApprovalOnSave({ role: 'TIENDA', source: 'DISTRIBUIDOR', discountPercent: 0.35, maxTiendaDiscountPercent: 0.1, actorName: 'Ana' });
  check(distRes.discountApproval === null && !distRes.forceDraft, 'DISTRIBUIDOR no entra al flujo de tope TIENDA');

  /* ---------- 2. API E2E tests ---------- */
  const existingSettings = await db.settings.findUnique({ where: { id: 'default' } });
  if (!existingSettings) {
    await db.settings.create({ data: { id: 'default', companyName: 'ZZ-E2E Discount Co', maxTiendaDiscountPercent: 0.1 } });
    seededSettings = true;
  } else {
    origCap = existingSettings.maxTiendaDiscountPercent;
  }

  const pwHash = await hashPassword('ClaveSegura123!');
  const admin = await db.user.create({
    data: { name: 'ZZ-E2E Admin Disc', email: `zz-e2e-disc-admin-${stamp}@test.local`, passwordHash: pwHash, role: 'ADMIN' },
  });
  const tienda = await db.user.create({
    data: { name: 'ZZ-E2E Tienda Disc', email: `zz-e2e-disc-tienda-${stamp}@test.local`, passwordHash: pwHash, role: 'TIENDA' },
  });
  createdUserIds.push(admin.id, tienda.id);
  const adminCookie = `nahu_session=${await createSession({ id: admin.id, role: 'ADMIN', passwordHash: pwHash })}`;
  const tiendaCookie = `nahu_session=${await createSession({ id: tienda.id, role: 'TIENDA', passwordHash: pwHash })}`;

  const rCap = await call(await putSettings(req('PUT', '/api/settings', adminCookie, { maxTiendaDiscountPercent: 0.1 })));
  check(rCap.status === 200 && rCap.json.maxTiendaDiscountPercent === 0.1, 'PUT /api/settings guarda maxTiendaDiscountPercent=0.1', String(rCap.status));

  const mat = await db.material.create({
    data: { name: `ZZ-E2E Disc Mat ${stamp}`, type: 'TABLERO', costPerM2: 300, edgeBandCostMl: 20, sheetWidth: 1220, sheetLength: 2440, sheetCost: 900 },
  });
  createdMaterialId = mat.id;
  const furn = await db.furniture.create({
    data: {
      code: `ZZ-E2E-DSC-${String(stamp).slice(-5)}`,
      name: 'ZZ-E2E Modulo Discount',
      category: 'Base',
      width: 600,
      height: 720,
      depth: 560,
      pieces: { create: { name: 'Lateral', qty: 2, length: 720, width: 560, materialId: mat.id } },
    },
  });
  createdFurnitureId = furn.id;

  const basePayload = (discountPercent: number, name: string) => ({
    clientName: `ZZ-E2E ${name}`,
    finish: 'BLANCO',
    applyDistributor: false,
    discountPercent,
    items: [{ furnitureId: furn.id, qty: 2 }],
  });

  // ADMIN 25% -> unblocked
  const rAdminQ = await call(await createQuotation(req('POST', '/api/quotations', adminCookie, basePayload(0.25, 'Admin25'))));
  check(rAdminQ.status === 201 && rAdminQ.json.discountApproval === null, 'ADMIN crea cotización con 25% sin bloqueo');
  const adminQId = rAdminQ.json.id as string;
  createdQuotationIds.push(adminQId);
  check((await patchQuotation(req('PATCH', `/api/quotations/${adminQId}`, adminCookie, { status: 'ENVIADA' }), { params: Promise.resolve({ id: adminQId }) })).status === 200, 'ADMIN envía cotización con 25%');
  check((await pdfRoute(req('GET', `/api/quotations/${adminQId}/pdf`, adminCookie), { params: Promise.resolve({ id: adminQId }) })).status === 200, 'ADMIN descarga PDF con 25%');
  check((await orderRoute(req('POST', `/api/quotations/${adminQId}/order`, adminCookie), { params: Promise.resolve({ id: adminQId }) })).status === 200, 'ADMIN convierte a pedido con 25%');

  // TIENDA 5% -> within cap, unblocked
  const rTiendaOk = await call(await createQuotation(req('POST', '/api/quotations', tiendaCookie, basePayload(0.05, 'Tienda5'))));
  check(rTiendaOk.status === 201 && rTiendaOk.json.discountApproval === null, 'TIENDA crea cotización con 5% dentro del tope');
  const tiendaOkId = rTiendaOk.json.id as string;
  createdQuotationIds.push(tiendaOkId);
  check((await patchQuotation(req('PATCH', `/api/quotations/${tiendaOkId}`, tiendaCookie, { status: 'ENVIADA' }), { params: Promise.resolve({ id: tiendaOkId }) })).status === 200, 'TIENDA envía cotización con 5%');
  check((await pdfRoute(req('GET', `/api/quotations/${tiendaOkId}/pdf`, tiendaCookie), { params: Promise.resolve({ id: tiendaOkId }) })).status === 200, 'TIENDA descarga PDF con 5%');

  // TIENDA 20% -> PENDIENTE & blocked
  const rTiendaOver = await call(await createQuotation(req('POST', '/api/quotations', tiendaCookie, basePayload(0.2, 'Tienda20'))));
  check(
    rTiendaOver.status === 201 && rTiendaOver.json.status === 'BORRADOR' && rTiendaOver.json.discountApproval === 'PENDIENTE',
    'TIENDA con 20% queda en BORRADOR con discountApproval=PENDIENTE'
  );
  const overId = rTiendaOver.json.id as string;
  createdQuotationIds.push(overId);

  const rSendBlocked = await call(await patchQuotation(req('PATCH', `/api/quotations/${overId}`, tiendaCookie, { status: 'ENVIADA' }), { params: Promise.resolve({ id: overId }) }));
  check(rSendBlocked.status === 409 && rSendBlocked.json.code === 'DISCOUNT_APPROVAL_REQUIRED', 'Bloquea ENVIADA mientras discountApproval=PENDIENTE (409)');
  const rAccBlocked = await call(await patchQuotation(req('PATCH', `/api/quotations/${overId}`, tiendaCookie, { status: 'ACEPTADA' }), { params: Promise.resolve({ id: overId }) }));
  check(rAccBlocked.status === 409 && rAccBlocked.json.code === 'DISCOUNT_APPROVAL_REQUIRED', 'Bloquea ACEPTADA mientras discountApproval=PENDIENTE (409)');
  const rOrderBlocked = await call(await orderRoute(req('POST', `/api/quotations/${overId}/order`, tiendaCookie), { params: Promise.resolve({ id: overId }) }));
  check(rOrderBlocked.status === 409 && rOrderBlocked.json.code === 'DISCOUNT_APPROVAL_REQUIRED', 'Bloquea convertir a pedido mientras discountApproval=PENDIENTE (409)');
  const rPdfBlocked = await call(await pdfRoute(req('GET', `/api/quotations/${overId}/pdf`, tiendaCookie), { params: Promise.resolve({ id: overId }) }));
  check(rPdfBlocked.status === 409 && rPdfBlocked.json.code === 'DISCOUNT_APPROVAL_REQUIRED', 'Bloquea PDF comercial mientras discountApproval=PENDIENTE (409)');
  const rTiendaApprove = await call(await discountApprovalRoute(req('POST', `/api/quotations/${overId}/discount-approval`, tiendaCookie, { decision: 'APPROVE' }), { params: Promise.resolve({ id: overId }) }));
  check(rTiendaApprove.status === 403, 'TIENDA NO puede aprobar su propio descuento (403)');

  // Lowering discount to 8% auto-clears approval
  const rLower = await call(await putQuotation(req('PUT', `/api/quotations/${overId}`, tiendaCookie, basePayload(0.08, 'Tienda8')), { params: Promise.resolve({ id: overId }) }));
  check(rLower.status === 200 && rLower.json.discountApproval === null, 'Bajar descuento a 8% libera la aprobación automáticamente');
  check((await patchQuotation(req('PATCH', `/api/quotations/${overId}`, tiendaCookie, { status: 'ENVIADA' }), { params: Promise.resolve({ id: overId }) })).status === 200, 'Tras bajar a 8%, ENVIADA responde 200');

  // Raising back to 20% forces BORRADOR + PENDIENTE
  const rRaise = await call(await putQuotation(req('PUT', `/api/quotations/${overId}`, tiendaCookie, basePayload(0.2, 'Tienda20Again')), { params: Promise.resolve({ id: overId }) }));
  check(rRaise.status === 200 && rRaise.json.status === 'BORRADOR' && rRaise.json.discountApproval === 'PENDIENTE', 'Subir descuento de nuevo a 20% regresa a BORRADOR + PENDIENTE');

  // ADMIN rejects -> RECHAZADO & still blocked & audited
  const rReject = await call(await discountApprovalRoute(req('POST', `/api/quotations/${overId}/discount-approval`, adminCookie, { decision: 'REJECT', note: 'Margen muy bajo' }), { params: Promise.resolve({ id: overId }) }));
  check(rReject.status === 200 && rReject.json.quotation?.discountApproval === 'RECHAZADO', 'ADMIN rechaza descuento -> RECHAZADO');
  check((await orderRoute(req('POST', `/api/quotations/${overId}/order`, tiendaCookie), { params: Promise.resolve({ id: overId }) })).status === 409, 'Sigue bloqueado con discountApproval=RECHAZADO (409)');

  // ADMIN approves -> APROBADO & unblocked & audited
  const rApprove = await call(await discountApprovalRoute(req('POST', `/api/quotations/${overId}/discount-approval`, adminCookie, { decision: 'APPROVE', note: 'Autorizado por cierre' }), { params: Promise.resolve({ id: overId }) }));
  check(rApprove.status === 200 && rApprove.json.quotation?.discountApproval === 'APROBADO', 'ADMIN aprueba descuento -> APROBADO');
  check((await patchQuotation(req('PATCH', `/api/quotations/${overId}`, tiendaCookie, { status: 'ENVIADA' }), { params: Promise.resolve({ id: overId }) })).status === 200, 'Tras aprobar, ENVIADA responde 200');
  check((await pdfRoute(req('GET', `/api/quotations/${overId}/pdf`, tiendaCookie), { params: Promise.resolve({ id: overId }) })).status === 200, 'Tras aprobar, PDF responde 200');
  check((await orderRoute(req('POST', `/api/quotations/${overId}/order`, tiendaCookie), { params: Promise.resolve({ id: overId }) })).status === 200, 'Tras aprobar, convertir a pedido responde 200');

  const auditEntries = await db.auditLog.findMany({ where: { entityId: overId } });
  const auditActions = new Set(auditEntries.map((a) => a.action));
  check(auditActions.has('DISCOUNT_REJECTED') && auditActions.has('DISCOUNT_APPROVED'), 'AuditLog registró DISCOUNT_REJECTED y DISCOUNT_APPROVED');
}

try {
  await main();
} finally {
  await db.quotationStatusLog.deleteMany({ where: { quotationId: { in: createdQuotationIds } } }).catch(() => {});
  await db.quotation.deleteMany({ where: { id: { in: createdQuotationIds } } }).catch(() => {});
  await db.session.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  if (createdFurnitureId) await db.furniture.delete({ where: { id: createdFurnitureId } }).catch(() => {});
  if (createdMaterialId) await db.material.delete({ where: { id: createdMaterialId } }).catch(() => {});
  await db.auditLog.deleteMany({ where: { entityId: { in: [...createdQuotationIds, 'default'] } } }).catch(() => {});
  if (seededSettings) {
    await db.settings.delete({ where: { id: 'default' } }).catch(() => {});
  } else if (origCap !== null) {
    await db.settings.update({ where: { id: 'default' }, data: { maxTiendaDiscountPercent: origCap } }).catch(() => {});
  }
  console.log('\nlimpieza: datos ZZ-E2E eliminados');
}

if (failures > 0) {
  console.error(`\n${failures} FALLO(S), ${passed} OK`);
  process.exit(1);
}
console.log(`\nE2E TOPE DE DESCUENTO COMPLETO — ${passed} verificaciones OK`);
