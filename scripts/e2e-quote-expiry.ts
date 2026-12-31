/* Unit + E2E tests for quote validity period (validUntil), alerts, and expired lock.
   Run against temporary SQLite:
     DATABASE_URL=file:/tmp/ci-quote-expiry.db bun scripts/e2e-quote-expiry.ts */
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { businessInstant, businessParts } from '@/lib/business-time';
import {
  expiryLabel,
  getQuoteExpiry,
  isQuoteExpired,
  listExpiringQuotes,
  sentStamp,
} from '@/lib/quote-expiry';
import { PUT as putSettings } from '@/app/api/settings/route';
import { PATCH as patchQuotation } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { GET as pdfRoute } from '@/app/api/quotations/[id]/pdf/route';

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
let originalValidDays: number | null = null;

async function main() {
  /* ---------- 1. Unit tests ---------- */
  const fixedNow = businessInstant(2026, 6, 10, 14, 0, 0);
  const stamped = sentStamp(10, fixedNow);
  const stampedParts = businessParts(stamped.validUntil);
  assert.equal(stampedParts.year, 2026);
  assert.equal(stampedParts.month, 6);
  assert.equal(stampedParts.day, 20);
  check(true, 'sentStamp congela validUntil a +10 días naturales en hora de México');

  check(
    getQuoteExpiry({ orderCode: null, status: 'ENVIADA', validUntil: null }, fixedNow).state === 'NONE' &&
      !isQuoteExpired({ orderCode: null, status: 'ENVIADA', validUntil: null }, fixedNow),
    'validUntil=null (histórico) devuelve NONE y no bloquea'
  );

  const pastDate = businessInstant(2026, 6, 8, 23, 59, 59);
  check(
    getQuoteExpiry({ orderCode: 'PED-2026-0001', status: 'PRODUCCION', validUntil: pastDate }, fixedNow).state === 'NONE',
    'Un pedido ya convertido nunca se marca vencido'
  );

  const expiredInfo = getQuoteExpiry({ orderCode: null, status: 'ENVIADA', validUntil: pastDate }, fixedNow);
  check(
    expiredInfo.state === 'EXPIRED' && isQuoteExpired({ orderCode: null, status: 'ENVIADA', validUntil: pastDate }, fixedNow) && expiredInfo.label === 'Vencida hace 2 días',
    'Cotización vencida hace 2 días devuelve EXPIRED',
    expiredInfo.label ?? ''
  );

  const todayDate = businessInstant(2026, 6, 10, 23, 59, 59);
  const tomorrowDate = businessInstant(2026, 6, 11, 23, 59, 59);
  const twoDaysDate = businessInstant(2026, 6, 12, 23, 59, 59);
  const threeDaysDate = businessInstant(2026, 6, 13, 23, 59, 59);
  check(getQuoteExpiry({ status: 'ENVIADA', validUntil: todayDate }, fixedNow).state === 'EXPIRING_SOON', 'Vence hoy = EXPIRING_SOON');
  check(getQuoteExpiry({ status: 'ENVIADA', validUntil: tomorrowDate }, fixedNow).state === 'EXPIRING_SOON', 'Vence mañana = EXPIRING_SOON');
  check(getQuoteExpiry({ status: 'ENVIADA', validUntil: twoDaysDate }, fixedNow).state === 'EXPIRING_SOON', 'Vence en 2 días = EXPIRING_SOON');
  check(
    getQuoteExpiry({ status: 'ENVIADA', validUntil: threeDaysDate }, fixedNow).state === 'ACTIVE' &&
      (expiryLabel({ status: 'ENVIADA', validUntil: threeDaysDate }, fixedNow) ?? '').startsWith('Vigente hasta'),
    'Vence en 3 días = ACTIVE'
  );

  const buckets = listExpiringQuotes(
    [
      { id: 'a', status: 'ENVIADA', validUntil: businessInstant(2026, 6, 9, 23, 59, 59) },
      { id: 'b', status: 'ENVIADA', validUntil: businessInstant(2026, 6, 5, 23, 59, 59) },
      { id: 'c', status: 'ENVIADA', validUntil: twoDaysDate },
      { id: 'd', status: 'ENVIADA', validUntil: todayDate },
      { id: 'e', status: 'ENVIADA', validUntil: threeDaysDate },
      { id: 'f', status: 'CANCELADA', validUntil: pastDate },
    ],
    fixedNow
  );
  check(
    buckets.expired.map((x) => x.quote.id).join(',') === 'b,a' &&
      buckets.expiringSoon.map((x) => x.quote.id).join(',') === 'd,c',
    'listExpiringQuotes agrupa y ordena por urgencia correctamente'
  );

  /* ---------- 2. E2E API tests ---------- */
  const existingSettings = await db.settings.findUnique({ where: { id: 'default' } });
  if (!existingSettings) {
    await db.settings.create({ data: { id: 'default', companyName: 'ZZ-E2E Expiry Co', quoteValidDays: 15 } });
    seededSettings = true;
  } else {
    originalValidDays = existingSettings.quoteValidDays;
  }

  const pwHash = await hashPassword('ClaveSegura123!');
  const admin = await db.user.create({
    data: {
      name: 'ZZ-E2E Admin Expiry',
      email: `zz-e2e-exp-admin-${stamp}@test.local`,
      passwordHash: pwHash,
      role: 'ADMIN',
    },
  });
  createdUserIds.push(admin.id);
  const adminCookie = `nahu_session=${await createSession({ id: admin.id, role: 'ADMIN', passwordHash: pwHash })}`;

  const rSet = await call(await putSettings(req('PUT', '/api/settings', adminCookie, { quoteValidDays: 10 })));
  check(rSet.status === 200 && rSet.json.quoteValidDays === 10, 'PUT /api/settings guarda quoteValidDays=10', String(rSet.status));

  const mat = await db.material.create({
    data: {
      name: `ZZ-E2E Exp Mat ${stamp}`,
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
      code: `ZZ-E2E-EXP-${String(stamp).slice(-5)}`,
      name: 'ZZ-E2E Modulo Expiry',
      category: 'Base',
      width: 600,
      height: 720,
      depth: 560,
      pieces: { create: { name: 'Lateral', qty: 2, length: 720, width: 560, materialId: mat.id } },
    },
  });
  createdFurnitureId = furn.id;

  const makeDraft = async (kind: 'MUEBLE' | 'MAQUILA', suffix: string) => {
    const q = await db.quotation.create({
      data: {
        folio: `ZZ-EXP-${suffix}-${String(stamp).slice(-4)}`,
        kind,
        source: 'TIENDA',
        clientName: `ZZ-E2E Exp ${suffix}`,
        finish: 'BLANCO',
        status: 'BORRADOR',
        furnitureCost: 500,
        furnitureSale: 3000,
        ivaAmount: 480,
        totalWithIva: 3480,
        distributorFurniture: 1950,
        distributorIva: 312,
        distributorTotal: 2262,
        items:
          kind === 'MUEBLE'
            ? {
                create: {
                  furnitureId: furn.id,
                  code: furn.code,
                  name: furn.name,
                  width: 600,
                  height: 720,
                  depth: 560,
                  qty: 1,
                  unitCost: 500,
                  unitPrice: 3000,
                },
              }
            : undefined,
      },
    });
    createdQuotationIds.push(q.id);
    return q;
  };

  const qMueble = await makeDraft('MUEBLE', 'M');
  const qMaquila = await makeDraft('MAQUILA', 'Q');
  const qHist = await makeDraft('MUEBLE', 'H');

  // Sending freezes sentAt and validUntil (~10 days) for both MUEBLE and MAQUILA
  for (const [label, q] of [['MUEBLE', qMueble], ['MAQUILA', qMaquila]] as const) {
    const rSend = await call(
      await patchQuotation(req('PATCH', `/api/quotations/${q.id}`, adminCookie, { status: 'ENVIADA' }), {
        params: Promise.resolve({ id: q.id }),
      })
    );
    check(
      rSend.status === 200 && !!rSend.json.sentAt && !!rSend.json.validUntil,
      `Al pasar ${label} a ENVIADA se congelan sentAt y validUntil`,
      String(rSend.status)
    );
  }

  // Commercial PDF still renders cleanly with validUntil
  const pdfRes = await pdfRoute(req('GET', `/api/quotations/${qMueble.id}/pdf`, adminCookie), {
    params: Promise.resolve({ id: qMueble.id }),
  });
  check(
    pdfRes.status === 200 && pdfRes.headers.get('content-type')?.includes('application/pdf') === true,
    'PDF comercial responde 200 con fecha de vigencia',
    String(pdfRes.status)
  );

  // Backdate validUntil -> accept and convert must return 409 QUOTE_EXPIRED
  const expiredAt = new Date(Date.now() - 3 * 86_400_000);
  await db.quotation.update({ where: { id: qMueble.id }, data: { validUntil: expiredAt } });

  const rAcceptExpired = await call(
    await patchQuotation(req('PATCH', `/api/quotations/${qMueble.id}`, adminCookie, { status: 'ACEPTADA' }), {
      params: Promise.resolve({ id: qMueble.id }),
    })
  );
  check(
    rAcceptExpired.status === 409 && rAcceptExpired.json.code === 'QUOTE_EXPIRED',
    'Aceptar cotización vencida devuelve 409 QUOTE_EXPIRED',
    String(rAcceptExpired.status)
  );

  const rOrderExpired = await call(
    await orderRoute(req('POST', `/api/quotations/${qMueble.id}/order`, adminCookie), {
      params: Promise.resolve({ id: qMueble.id }),
    })
  );
  check(
    rOrderExpired.status === 409 && rOrderExpired.json.code === 'QUOTE_EXPIRED',
    'Convertir a pedido cotización vencida devuelve 409 QUOTE_EXPIRED',
    String(rOrderExpired.status)
  );

  // Renew restores future validUntil -> accept and order succeed
  const rRenew = await call(
    await patchQuotation(req('PATCH', `/api/quotations/${qMueble.id}`, adminCookie, { renew: true }), {
      params: Promise.resolve({ id: qMueble.id }),
    })
  );
  check(
    rRenew.status === 200 && rRenew.json.validUntil && new Date(rRenew.json.validUntil).getTime() > Date.now(),
    'Renovar vigencia actualiza validUntil al futuro',
    String(rRenew.status)
  );

  const rAcceptOk = await call(
    await patchQuotation(req('PATCH', `/api/quotations/${qMueble.id}`, adminCookie, { status: 'ACEPTADA' }), {
      params: Promise.resolve({ id: qMueble.id }),
    })
  );
  check(rAcceptOk.status === 200, 'Tras renovar, aceptar responde 200', String(rAcceptOk.status));

  const rOrderOk = await call(
    await orderRoute(req('POST', `/api/quotations/${qMueble.id}/order`, adminCookie), {
      params: Promise.resolve({ id: qMueble.id }),
    })
  );
  check(rOrderOk.status === 200 && !!rOrderOk.json.orderCode, 'Tras renovar, convertir a pedido responde 200', String(rOrderOk.status));

  // Historical quotation (validUntil = null) remains acceptable and convertible
  const rHistAccept = await call(
    await patchQuotation(req('PATCH', `/api/quotations/${qHist.id}`, adminCookie, { status: 'ACEPTADA' }), {
      params: Promise.resolve({ id: qHist.id }),
    })
  );
  const rHistOrder = await call(
    await orderRoute(req('POST', `/api/quotations/${qHist.id}/order`, adminCookie), {
      params: Promise.resolve({ id: qHist.id }),
    })
  );
  check(
    rHistAccept.status === 200 && rHistOrder.status === 200 && !!rHistOrder.json.orderCode,
    'Cotización histórica con validUntil=null sigue aceptándose y convirtiéndose'
  );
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
  } else if (originalValidDays !== null) {
    await db.settings.update({ where: { id: 'default' }, data: { quoteValidDays: originalValidDays } }).catch(() => {});
  }
  console.log('\nlimpieza: datos ZZ-E2E eliminados');
}

if (failures > 0) {
  console.error(`\n${failures} FALLO(S), ${passed} OK`);
  process.exit(1);
}
console.log(`\nE2E VIGENCIA DE COTIZACIONES COMPLETO — ${passed} verificaciones OK`);
