/* E2E: bitácora general de auditoría (AuditLog).
   Verifica permisos por rol (solo ADMIN), solo lectura, registro de acciones sensibles
   e integridad intacta de QuotationStatusLog.
   Ejecutar contra SQLite temporal:
     DATABASE_URL=file:/tmp/ci-audit.db bun scripts/e2e-audit.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import * as auditRoute from '@/app/api/audit/route';
import { PUT as putSettings } from '@/app/api/settings/route';
import { POST as createUser } from '@/app/api/users/route';
import { PATCH as patchUser } from '@/app/api/users/[id]/route';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PATCH as patchQuotation, DELETE as deleteQuotation } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { POST as postPayment } from '@/app/api/quotations/[id]/payments/route';
import { POST as reversePayment } from '@/app/api/quotations/[id]/payments/[paymentId]/reverse/route';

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
const createdClientIds: string[] = [];
let createdFurnitureId: string | null = null;
let createdMaterialId: string | null = null;
let seededSettings = false;
const auditBefore = new Date(Date.now() - 1000);

async function main() {

  // Check read-only exports on /api/audit
  const exportedMethods = Object.keys(auditRoute).filter((k) =>
    ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(k)
  );
  check(
    exportedMethods.length === 1 && exportedMethods[0] === 'GET',
    '/api/audit solo exporta GET (estrictamente solo lectura)',
    exportedMethods.join(',')
  );

  // Create users for all 4 roles
  const makeUser = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE' | 'DISTRIBUIDOR', label: string) => {
    const pwHash = await hashPassword('ClaveSegura123!');
    let clientId: string | null = null;
    if (role === 'CLIENTE' || role === 'DISTRIBUIDOR') {
      const client = await db.client.create({
        data: {
          name: `ZZ-E2E ${label} ${stamp}`,
          kind: role === 'DISTRIBUIDOR' ? 'DISTRIBUIDOR' : 'PARTICULAR',
          phone: `55${String(stamp).slice(-7)}${role === 'DISTRIBUIDOR' ? '2' : '1'}`,
        },
      });
      clientId = client.id;
      createdClientIds.push(client.id);
    }
    const u = await db.user.create({
      data: {
        name: `ZZ-E2E ${label}`,
        email: `zz-e2e-audit-${role.toLowerCase()}-${stamp}@test.local`,
        passwordHash: pwHash,
        role,
        clientId,
      },
    });
    createdUserIds.push(u.id);
    const token = await createSession({ id: u.id, role, passwordHash: pwHash });
    return { user: u, cookie: `nahu_session=${token}` };
  };

  const admin = await makeUser('ADMIN', 'Admin');
  const tienda = await makeUser('TIENDA', 'Tienda');
  const cliente = await makeUser('CLIENTE', 'Cliente');
  const distribuidor = await makeUser('DISTRIBUIDOR', 'Distribuidor');

  // 1) Role-based access control on GET /api/audit
  const rUnauth = await call(await auditRoute.GET(req('GET', '/api/audit', null)));
  check(rUnauth.status === 401, 'GET /api/audit sin sesión devuelve 401', String(rUnauth.status));

  for (const [label, cookie] of [
    ['TIENDA', tienda.cookie],
    ['CLIENTE', cliente.cookie],
    ['DISTRIBUIDOR', distribuidor.cookie],
  ] as const) {
    const r = await call(await auditRoute.GET(req('GET', '/api/audit', cookie)));
    check(r.status === 403, `GET /api/audit como ${label} devuelve 403`, String(r.status));
  }

  const rAdminInit = await call(await auditRoute.GET(req('GET', '/api/audit', admin.cookie)));
  check(
    rAdminInit.status === 200 && Array.isArray(rAdminInit.json.entries),
    'GET /api/audit como ADMIN devuelve 200 y entries[]',
    String(rAdminInit.status)
  );

  // 2) Ensure Settings row exists, then update creates SETTINGS_UPDATED
  const hadSettings = await db.settings.findUnique({ where: { id: 'default' }, select: { id: true } });
  if (!hadSettings) {
    await db.settings.create({ data: { id: 'default' } });
    seededSettings = true;
  }
  const rSet = await call(
    await putSettings(req('PUT', '/api/settings', admin.cookie, { companyName: 'ZZ-E2E Cocina Audit' }))
  );
  check(rSet.status === 200, 'PUT /api/settings responde 200', String(rSet.status));

  // 3) User creation and deactivation
  const rNewUser = await call(
    await createUser(
      req('POST', '/api/users', admin.cookie, {
        name: `ZZ-E2E Operador ${stamp}`,
        email: `zz-e2e-audit-op-${stamp}@test.local`,
        role: 'TIENDA',
        password: 'PasswordTmp123!',
      })
    )
  );
  check(rNewUser.status === 201 && !!rNewUser.json.user?.id, 'POST /api/users crea usuario', String(rNewUser.status));
  const opId = rNewUser.json.user.id as string;
  createdUserIds.push(opId);

  const rDeact = await call(
    await patchUser(req('PATCH', `/api/users/${opId}`, admin.cookie, { active: false }), {
      params: Promise.resolve({ id: opId }),
    })
  );
  check(rDeact.status === 200, 'PATCH /api/users/[id] desactiva usuario', String(rDeact.status));

  // 4) Create minimal self-contained furniture fixture for quotation lifecycle tests
  const mat = await db.material.create({
    data: {
      name: `ZZ-E2E Audit Mat ${stamp}`,
      type: 'TABLERO',
      costPerM2: 300,
      edgeBandCostMl: 20,
      sheetWidth: 1220,
      sheetLength: 2440,
      sheetCost: 900,
    },
  });
  createdMaterialId = mat.id;
  const furn = await db.furniture.create({
    data: {
      code: `ZZ-E2E-AUD-${String(stamp).slice(-6)}`,
      name: 'ZZ-E2E Modulo Audit',
      category: 'Base',
      width: 600,
      height: 720,
      depth: 560,
      pieces: {
        create: {
          name: 'Lateral',
          qty: 2,
          length: 720,
          width: 560,
          materialId: mat.id,
        },
      },
    },
  });
  createdFurnitureId = furn.id;

  const qRes = await call(
    await createQuotation(
      req('POST', '/api/quotations', tienda.cookie, {
        clientName: `ZZ-E2E Cliente ${stamp}`,
        finish: 'BLANCO',
        applyDistributor: false,
        items: [{ furnitureId: furn.id, qty: 2 }],
      })
    )
  );
  check(qRes.status === 201 && !!qRes.json.id, 'POST /api/quotations crea cotización', String(qRes.status));
  const qId = qRes.json.id as string;
  createdQuotationIds.push(qId);

  const rStatus = await call(
    await patchQuotation(req('PATCH', `/api/quotations/${qId}`, tienda.cookie, { status: 'ENVIADA' }), {
      params: Promise.resolve({ id: qId }),
    })
  );
  check(rStatus.status === 200, 'PATCH /api/quotations/[id] cambia estado a ENVIADA', String(rStatus.status));

  const statusLogs = await db.quotationStatusLog.findMany({ where: { quotationId: qId } });
  check(
    statusLogs.some((l) => l.toStatus === 'ENVIADA'),
    'QuotationStatusLog sigue registrando el cambio de estado intacto',
    `count=${statusLogs.length}`
  );

  const rOrder = await call(
    await orderRoute(req('POST', `/api/quotations/${qId}/order`, tienda.cookie), {
      params: Promise.resolve({ id: qId }),
    })
  );
  check(rOrder.status === 200 && !!rOrder.json.orderCode, 'POST /api/quotations/[id]/order genera pedido', String(rOrder.status));

  const rPay = await call(
    await postPayment(
      req('POST', `/api/quotations/${qId}/payments`, tienda.cookie, {
        amount: 500,
        method: 'TRANSFERENCIA',
        reference: 'ZZ-E2E-REF',
      }),
      { params: Promise.resolve({ id: qId }) }
    )
  );
  check(rPay.status === 201 && !!rPay.json.payment?.id, 'POST /api/quotations/[id]/payments registra cobro', String(rPay.status));
  const payId = rPay.json.payment.id as string;

  const rRev = await call(
    await reversePayment(
      req('POST', `/api/quotations/${qId}/payments/${payId}/reverse`, admin.cookie, {
        reason: 'ZZ-E2E reversa de prueba',
      }),
      { params: Promise.resolve({ id: qId, paymentId: payId }) }
    )
  );
  check(rRev.status === 201, 'POST /api/quotations/[id]/payments/[paymentId]/reverse revierte cobro', String(rRev.status));

  // 5) Deletable draft deletion creates QUOTATION_DELETED
  const dRes = await call(
    await createQuotation(
      req('POST', '/api/quotations', admin.cookie, {
        clientName: `ZZ-E2E Draft ${stamp}`,
        finish: 'BLANCO',
        applyDistributor: false,
        items: [{ furnitureId: furn.id, qty: 1 }],
      })
    )
  );
  const draftId = dRes.json.id as string;
  createdQuotationIds.push(draftId);

  const rDel = await call(
    await deleteQuotation(req('DELETE', `/api/quotations/${draftId}`, admin.cookie), {
      params: Promise.resolve({ id: draftId }),
    })
  );
  check(rDel.status === 200, 'DELETE /api/quotations/[id] elimina borrador', String(rDel.status));

  // 6) Verify GET /api/audit returns all expected actions newest-first and honors limit
  const rAuditAll = await call<{ entries: Array<{ action: string; userRole: string; userName: string; entity: string; entityId: string; summary: string; createdAt: string }> }>(
    await auditRoute.GET(req('GET', '/api/audit?limit=50', admin.cookie))
  );
  const actions = new Set(rAuditAll.json.entries.map((e) => e.action));
  for (const expected of [
    'SETTINGS_UPDATED',
    'USER_CREATED',
    'USER_DEACTIVATED',
    'QUOTATION_STATUS_CHANGED',
    'ORDER_CREATED',
    'PAYMENT_CREATED',
    'PAYMENT_REVERSED',
    'QUOTATION_DELETED',
  ]) {
    check(actions.has(expected), `AuditLog registró ${expected}`);
  }

  const rLimit = await call<{ entries: Array<{ id: string; createdAt: string }> }>(
    await auditRoute.GET(req('GET', '/api/audit?limit=5', admin.cookie))
  );
  check(rLimit.status === 200 && rLimit.json.entries.length === 5, 'GET /api/audit?limit=5 respeta el límite', String(rLimit.json.entries.length));

  const newestFirst = rLimit.json.entries.every((entry, i, arr) =>
    i === 0 ? true : new Date(arr[i - 1].createdAt).getTime() >= new Date(entry.createdAt).getTime()
  );
  check(newestFirst, 'GET /api/audit devuelve entradas de la más reciente a la más antigua');

  const sample = rAuditAll.json.entries[0];
  check(
    Boolean(sample?.userName && sample?.userRole && sample?.action && sample?.entity && sample?.entityId && sample?.summary && sample?.createdAt),
    'Las entradas contienen todos los campos requeridos'
  );
}

try {
  await main();
} finally {
  // Cleanup temporary test data
  await db.payment.deleteMany({ where: { quotationId: { in: createdQuotationIds }, kind: 'REVERSA' } }).catch(() => {});
  await db.payment.deleteMany({ where: { quotationId: { in: createdQuotationIds } } }).catch(() => {});
  await db.quotationStatusLog.deleteMany({ where: { quotationId: { in: createdQuotationIds } } }).catch(() => {});
  await db.quotation.deleteMany({ where: { id: { in: createdQuotationIds } } }).catch(() => {});
  await db.session.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  await db.client.deleteMany({ where: { id: { in: createdClientIds } } }).catch(() => {});
  if (createdFurnitureId) await db.furniture.delete({ where: { id: createdFurnitureId } }).catch(() => {});
  if (createdMaterialId) await db.material.delete({ where: { id: createdMaterialId } }).catch(() => {});
  if (seededSettings) await db.settings.delete({ where: { id: 'default' } }).catch(() => {});
  await db.auditLog.deleteMany({ where: { createdAt: { gte: auditBefore } } }).catch(() => {});
  console.log('\nlimpieza: datos ZZ-E2E eliminados');
}

if (failures > 0) {
  console.error(`\n${failures} FALLO(S), ${passed} OK`);
  process.exit(1);
}
console.log(`\nE2E AUDITORÍA COMPLETO — ${passed} verificaciones OK`);
