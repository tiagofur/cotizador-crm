/* E2E de los flujos internos corregidos (CRM, cotizaciones, catálogo, configuración).
   Llama a los manejadores de ruta como lo hacen e2e-distributors.ts y e2e-optimization.ts, con
   cookies firmadas, y usa datos temporales ZZ-E2E que borra al terminar.
   Ejecutar SIEMPRE contra una copia, con cwd = raíz del proyecto:
     DATABASE_URL=file:/tmp/copy.db bun scripts/e2e-flujos-internos.ts */
import { NextRequest } from 'next/server';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { PEDIDO_STATUSES, type QuotationStatus } from '@/lib/types';
import {
  conversionProblem,
  dropProblem,
  isDeliveryOverdue,
  isEditable,
  selectableStatuses,
  statusChangeProblem,
  statusOptions,
} from '@/lib/quotation-status';
import { contactTone, waPhone } from '@/lib/crm';
import { createQuotationFromInput, parseDeliveryDate } from '@/lib/server/queries';
import { POST as createClient } from '@/app/api/clients/route';
import { PATCH as patchClient, DELETE as deleteClient } from '@/app/api/clients/[id]/route';
import { GET as listInteractions, POST as createInteraction } from '@/app/api/clients/[id]/interactions/route';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PATCH as patchQuotation, DELETE as deleteQuotation } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { POST as duplicateRoute } from '@/app/api/quotations/[id]/duplicate/route';
import { GET as getFurniture, PATCH as patchFurniture, PUT as putFurniture, DELETE as deleteFurniture } from '@/app/api/furniture/[id]/route';
import { POST as createFurnitureRoute } from '@/app/api/furniture/route';
import { PUT as putSettings } from '@/app/api/settings/route';
import { PATCH as patchUser } from '@/app/api/users/[id]/route';
import { POST as upload } from '@/app/api/upload/route';
import { DELETE as deleteMaterial } from '@/app/api/materials/[id]/route';
import { POST as createProfile } from '@/app/api/finish-profiles/route';

type Json = Record<string, any>;
let failures = 0;
let passed = 0;
function check(cond: boolean, msg: string, extra = '') {
  if (cond) {
    passed++;
    console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  } else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

const BASE = 'http://localhost';
const cookieOf = (token: string) => `nahu_session=${token}`;
const P = (id: string) => ({ params: Promise.resolve({ id }) });

function send(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, cookie?: string, body?: unknown) {
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const body = async (res: Response): Promise<Json> => ((await res.json().catch(() => null)) ?? {}) as Json;

/* PNG de 1×1 válido */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

async function main() {
  const ts = Date.now();
  const stamp = String(ts).slice(-7);

  /* ---------- 0. Reglas puras (sin base de datos) ---------- */
  check(waPhone('322 288 8326') === '523222888326', 'waPhone agrega la lada 52 a un número de 10 dígitos');
  check(waPhone('+52 322 288 8326') === '523222888326', 'waPhone no duplica la lada si ya la trae');
  check(waPhone('523222888326') === '523222888326', 'waPhone respeta el 52 escrito junto');
  check(waPhone('123') === null && waPhone('') === null, 'waPhone devuelve null si el número no alcanza');

  const tienda = { orderCode: null, source: 'TIENDA' };
  const opts = selectableStatuses(tienda).join(',');
  check(!opts.includes('POR_APROBAR') && !opts.includes('SOLICITUD'), 'una cotización de tienda no ofrece Por aprobar ni Solicitud', opts);
  check(['ENVIADA', 'RECHAZADA', 'CANCELADA', 'ACEPTADA', 'BORRADOR'].every((s) => opts.includes(s)), 'una cotización de tienda sí ofrece Enviada, Aceptada, Rechazada y Cancelada');
  check(selectableStatuses({ orderCode: null, source: 'PORTAL' }).includes('SOLICITUD'), 'una solicitud del portal sí puede volver a Solicitud');
  check(selectableStatuses({ orderCode: 'PED-2026-0001', source: 'TIENDA' }).join() === PEDIDO_STATUSES.join(), 'un pedido solo toma estados de pedido');
  check(selectableStatuses({ orderCode: null, source: 'DISTRIBUIDOR' }).length === 0, 'un proyecto de distribuidor no se mueve a mano');

  check(!!statusChangeProblem({ ...tienda, status: 'BORRADOR', cutsEstimated: false }, 'POR_APROBAR'), 'Por aprobar no se asigna a mano (regla)');
  check(statusChangeProblem({ ...tienda, status: 'BORRADOR', cutsEstimated: false }, 'ENVIADA') === null, 'Borrador → Enviada es válido (regla)');
  const preCot = { orderCode: null, source: 'PORTAL', status: 'SOLICITUD', cutsEstimated: true };
  check(!!statusChangeProblem(preCot, 'ENVIADA'), 'una pre-cotización con cortes estimados no se formaliza (regla)');
  check(statusChangeProblem(preCot, 'CANCELADA') === null, 'una pre-cotización sí se puede cancelar (regla)');
  check(
    statusChangeProblem({ orderCode: null, source: 'DISTRIBUIDOR', status: 'POR_APROBAR', cutsEstimated: false }, 'ENVIADA')?.includes('apruébalo') === true,
    'un pedido de distribuidor por aprobar pide aprobarlo o rechazarlo (regla)'
  );

  check(conversionProblem({ status: 'BORRADOR', cutsEstimated: false }) === null, 'un borrador se convierte en pedido (regla)');
  check(conversionProblem({ status: 'ENVIADA', cutsEstimated: false }) === null, 'una enviada se convierte en pedido (regla)');
  check(!!conversionProblem({ status: 'SOLICITUD', cutsEstimated: false }), 'una solicitud no se convierte sin cambiar su estado (regla)');
  check(!!conversionProblem({ status: 'RECHAZADA', cutsEstimated: false }), 'una rechazada no se convierte (regla)');
  check(!!conversionProblem({ status: 'BORRADOR', cutsEstimated: true }), 'con cortes estimados no se convierte (regla)');

  check(dropProblem({ ...tienda, status: 'ENVIADA', cutsEstimated: false }, 'PRODUCCION') === null, 'soltar una enviada en En Producción la convierte en pedido');
  check(!!dropProblem({ ...tienda, status: 'SOLICITUD', cutsEstimated: true }, 'PRODUCCION'), 'soltar una solicitud con cortes estimados en En Producción no procede');
  check(!!dropProblem({ orderCode: 'PED-1', source: 'TIENDA', status: 'PRODUCCION', cutsEstimated: false }, 'BORRADOR'), 'un pedido no se arrastra a Borrador');
  check(dropProblem({ orderCode: 'PED-1', source: 'TIENDA', status: 'PRODUCCION', cutsEstimated: false }, 'PRODUCCION') === null, 'soltar en su propia columna no marca error');

  check(isEditable({ orderCode: null, source: 'TIENDA', status: 'BORRADOR' }), 'un borrador es editable');
  check(isEditable({ orderCode: 'PED-1', source: 'TIENDA', status: 'PRODUCCION' }), 'un pedido en producción es editable (revisión)');
  check(!isEditable({ orderCode: 'PED-1', source: 'TIENDA', status: 'ENTREGADA' }), 'un pedido entregado no es editable');
  check(!isEditable({ orderCode: null, source: 'DISTRIBUIDOR', status: 'POR_APROBAR' }), 'un proyecto de distribuidor no se edita desde la tienda');

  const day = 86400000;
  const yesterday = new Date(Date.now() - 2 * day).toISOString();
  const tomorrow = new Date(Date.now() + 2 * day).toISOString();
  const todayNoon = new Date();
  todayNoon.setHours(12, 0, 0, 0);
  check(isDeliveryOverdue(yesterday, 'ENVIADA'), 'entrega de ayer con documento abierto: vencida');
  check(!isDeliveryOverdue(todayNoon.toISOString(), 'ENVIADA'), 'entrega de hoy: aún no vencida');
  check(!isDeliveryOverdue(tomorrow, 'ENVIADA'), 'entrega de mañana: no vencida');
  check(!isDeliveryOverdue(yesterday, 'ENTREGADA') && !isDeliveryOverdue(yesterday, 'CANCELADA'), 'un documento entregado o cancelado no queda vencido');
  check(!isDeliveryOverdue(null, 'ENVIADA'), 'sin fecha no hay vencimiento');

  const clientAt = (days: number | null, stage = 'CONTACTADO') =>
    ({ id: 'c', kind: 'CARPINTERO', stage, lastContactAt: days === null ? null : new Date(Date.now() - days * day).toISOString() }) as never;
  check(contactTone(clientAt(3), 21) === 'ok', 'semáforo: 3 días sin contacto es verde');
  check(contactTone(clientAt(10), 21) === 'warn', 'semáforo: 10 días es ámbar');
  check(contactTone(clientAt(25), 21) === 'late', 'semáforo: 25 días con umbral 21 es rojo');
  check(contactTone(clientAt(25), 30) === 'warn', 'semáforo: respeta el umbral configurado (25 días con umbral 30 es ámbar)');
  check(contactTone(clientAt(null), 21) === 'late', 'semáforo: sin ningún contacto es rojo');
  check(contactTone(clientAt(40, 'PERDIDO'), 21) === 'ok', 'semáforo: un cliente perdido no alerta');

  check(parseDeliveryDate('2026-12-20')?.toISOString() === '2026-12-20T12:00:00.000Z', 'una fecha sin hora se guarda a mediodía UTC');
  check(parseDeliveryDate('2026-02-30') === null, '30 de febrero no es una fecha válida');
  check(parseDeliveryDate('') === null && parseDeliveryDate(null) === null, 'fecha vacía devuelve null');
  const odd = statusOptions({ orderCode: 'PED-9', source: 'TIENDA', status: 'ENVIADA' });
  check(odd[0] === 'ENVIADA' && odd.includes('PRODUCCION'), 'un pedido fuera de ciclo conserva su estado actual en el selector');

  /* ---------- Datos temporales ---------- */
  const furniture = await db.furniture.findFirstOrThrow({ where: { active: true, pieces: { some: {} } }, orderBy: { order: 'asc' } });
  const board = await db.material.findFirstOrThrow({ where: { type: 'TABLERO', active: true } });
  const admin = await db.user.findFirstOrThrow({ where: { role: 'ADMIN', active: true } });
  const adminCookie = cookieOf(await createSession({ id: admin.id, role: 'ADMIN', passwordHash: admin.passwordHash }));
  const tiendaUser = await db.user.create({
    data: { name: `ZZ-E2E Tienda ${ts}`, role: 'TIENDA', email: `zz-e2e-tienda-${ts}@test.mx`, passwordHash: await hashPassword('TiendaE2E2026') },
  });
  const tiendaCookie = cookieOf(await createSession({ id: tiendaUser.id, role: 'TIENDA', passwordHash: tiendaUser.passwordHash }));
  const settingsBefore = await db.settings.findUniqueOrThrow({ where: { id: 'default' } });

  const clientIds: string[] = [];
  const createdFiles: string[] = [];
  let tempFurniture: Json = {};
  let usedFurniture: Json = {};
  let tempMaterial: Json = {};
  let tempProfileId: string | null = null;

  const newClient = async (name: string, kind = 'PROSPECTO') => {
    const res = await createClient(send('POST', '/api/clients', adminCookie, { name, kind }));
    const c = await body(res);
    if (res.status !== 201) throw new Error(`No se pudo crear el cliente temporal: ${JSON.stringify(c)}`);
    clientIds.push(c.id);
    return c as Json;
  };

  try {
    /* ---------- 1. Tipo de cliente en ambos sentidos ---------- */
    const prospecto = await newClient(`ZZ-E2E Prospecto ${stamp}`);
    check(prospecto.kind === 'PROSPECTO', 'el cliente nuevo nace como Prospecto');
    const aDist = await patchClient(send('PATCH', `/api/clients/${prospecto.id}`, adminCookie, { kind: 'DISTRIBUIDOR' }), P(prospecto.id));
    check(aDist.status === 200 && (await body(aDist)).kind === 'DISTRIBUIDOR', 'prospecto → distribuidor (200)');
    const backToProspecto = await patchClient(send('PATCH', `/api/clients/${prospecto.id}`, adminCookie, { kind: 'PROSPECTO' }), P(prospecto.id));
    check(backToProspecto.status === 200 && (await body(backToProspecto)).kind === 'PROSPECTO', 'distribuidor → prospecto de vuelta (200)');
    await patchClient(send('PATCH', `/api/clients/${prospecto.id}`, adminCookie, { kind: 'DISTRIBUIDOR' }), P(prospecto.id));
    const portalUser = await db.user.create({
      data: { name: 'ZZ E2E portal', role: 'DISTRIBUIDOR', clientId: prospecto.id, phone: `3290000${stamp.slice(0, 3)}`, passwordHash: await hashPassword('ClaveE2E2026') },
    });
    const blocked = await patchClient(send('PATCH', `/api/clients/${prospecto.id}`, adminCookie, { kind: 'CARPINTERO' }), P(prospecto.id));
    check(blocked.status === 409 && String((await body(blocked)).error).includes('acceso al portal'), 'con acceso al portal no se puede cambiar de tipo (409)');
    await db.user.delete({ where: { id: portalUser.id } });
    const toCarpintero = await patchClient(send('PATCH', `/api/clients/${prospecto.id}`, adminCookie, { kind: 'CARPINTERO' }), P(prospecto.id));
    check(toCarpintero.status === 200 && (await body(toCarpintero)).kind === 'CARPINTERO', 'sin acceso al portal sí cambia a carpintero (200)');
    const badKind = await patchClient(send('PATCH', `/api/clients/${prospecto.id}`, adminCookie, { kind: 'NO_EXISTE' }), P(prospecto.id));
    check(badKind.status === 400, 'un tipo de cliente inválido se rechaza (400)');

    /* ---------- 2. Ciclo de una cotización de cocina ---------- */
    const buyer = await newClient(`ZZ-E2E Comprador ${stamp}`);
    const created = await body(
      await createQuotation(
        send('POST', '/api/quotations', adminCookie, { clientId: buyer.id, clientName: buyer.name, finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty: 1 }] })
      )
    );
    check(created.status === 'BORRADOR' && !!created.folio, `la cotización nace como Borrador (${created.folio})`);
    const quoteId = created.id as string;
    const afterCreate = await db.client.findUniqueOrThrow({ where: { id: buyer.id }, include: { interactions: true } });
    check(afterCreate.stage !== 'COTIZADO', 'guardar un borrador no deja al cliente en Cotizado');
    check(afterCreate.interactions.some((i) => i.subject === `Borrador ${created.folio}`), 'el borrador deja nota de borrador (no de envío) en el historial');

    const toPorAprobar = await patchQuotation(send('PATCH', `/api/quotations/${quoteId}`, adminCookie, { status: 'POR_APROBAR' }), P(quoteId));
    check(toPorAprobar.status === 400, 'Por aprobar no se asigna a mano en la API (400)');
    const toSolicitud = await patchQuotation(send('PATCH', `/api/quotations/${quoteId}`, adminCookie, { status: 'SOLICITUD' }), P(quoteId));
    check(toSolicitud.status === 400, 'una cotización de tienda no regresa a Solicitud (400)');
    const toEnviada = await patchQuotation(send('PATCH', `/api/quotations/${quoteId}`, adminCookie, { status: 'ENVIADA' }), P(quoteId));
    check(toEnviada.status === 200 && (await body(toEnviada)).status === 'ENVIADA', 'Borrador → Enviada (200)');
    const buyerAfterSend = await db.client.findUniqueOrThrow({ where: { id: buyer.id }, include: { interactions: true } });
    check(buyerAfterSend.stage === 'COTIZADO', 'al enviar, el cliente pasa a Cotizado');
    check(buyerAfterSend.interactions.some((i) => i.subject === `Cotización ${created.folio}`), 'al enviar queda la nota de envío en el historial');

    const ordered = await orderRoute(send('POST', `/api/quotations/${quoteId}/order`, tiendaCookie), P(quoteId));
    const orderedBody = await body(ordered);
    check(ordered.status === 200 && orderedBody.status === 'PRODUCCION' && !!orderedBody.orderCode, `una enviada se convierte en pedido En Producción (${orderedBody.orderCode})`);
    const orderCode = orderedBody.orderCode as string;
    const buyerAfterOrder = await db.client.findUniqueOrThrow({ where: { id: buyer.id }, include: { interactions: true } });
    check(buyerAfterOrder.stage === 'GANADO', 'al generar el pedido el cliente pasa a Ganado');
    check(buyerAfterOrder.interactions.some((i) => i.subject === `Pedido ${orderCode}`), 'el pedido queda en el historial del cliente');

    const backToBorrador = await patchQuotation(send('PATCH', `/api/quotations/${quoteId}`, adminCookie, { status: 'BORRADOR' }), P(quoteId));
    check(backToBorrador.status === 400, 'un pedido no regresa a Borrador (400)');
    const toTerminado = await patchQuotation(send('PATCH', `/api/quotations/${quoteId}`, adminCookie, { status: 'TERMINADO' }), P(quoteId));
    check(toTerminado.status === 200 && (await body(toTerminado)).status === 'TERMINADO', 'pedido → Terminado (200)');

    const badDate = await patchQuotation(send('PATCH', `/api/quotations/${quoteId}`, adminCookie, { estimatedDeliveryAt: '2026-02-30' }), P(quoteId));
    check(badDate.status === 400, 'una fecha de entrega imposible se rechaza (400)');
    const goodDate = await patchQuotation(send('PATCH', `/api/quotations/${quoteId}`, adminCookie, { estimatedDeliveryAt: '2026-12-20' }), P(quoteId));
    const stored = await db.quotation.findUniqueOrThrow({ where: { id: quoteId } });
    check(goodDate.status === 200 && stored.estimatedDeliveryAt?.toISOString() === '2026-12-20T12:00:00.000Z', 'la fecha de entrega se guarda como ese día (mediodía UTC)');
    const clearDate = await patchQuotation(send('PATCH', `/api/quotations/${quoteId}`, adminCookie, { estimatedDeliveryAt: null }), P(quoteId));
    const cleared = await db.quotation.findUniqueOrThrow({ where: { id: quoteId } });
    check(clearDate.status === 200 && cleared.estimatedDeliveryAt === null, 'la fecha de entrega se puede limpiar');

    const deniedDelete = await deleteQuotation(send('DELETE', `/api/quotations/${quoteId}`, tiendaCookie), P(quoteId));
    check(deniedDelete.status === 403, 'TIENDA no puede borrar documentos (403)');
    const deleted = await deleteQuotation(send('DELETE', `/api/quotations/${quoteId}`, adminCookie), P(quoteId));
    check(deleted.status === 200 && (await db.quotation.findUnique({ where: { id: quoteId } })) === null, 'ADMIN borra el documento (200)');
    const buyerAfterDelete = await db.client.findUniqueOrThrow({ where: { id: buyer.id }, include: { interactions: true } });
    check(buyerAfterDelete.interactions.length === 0, 'al borrar el documento se van sus notas del historial del cliente');
    check(buyerAfterDelete.lastContactAt === null, 'el último contacto del cliente se recalcula (queda sin contacto)');

    const withDocs = await newClient(`ZZ-E2E Con docs ${stamp}`);
    await createQuotation(send('POST', '/api/quotations', adminCookie, { clientId: withDocs.id, clientName: withDocs.name, finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty: 1 }] }));
    const blockedClient = await deleteClient(send('DELETE', `/api/clients/${withDocs.id}`, adminCookie), P(withDocs.id));
    check(blockedClient.status === 409 && String((await body(blockedClient)).error).includes('cotizaci'), 'no se borra un cliente con cotizaciones (409 y dice por qué)');
    const tiendaDelete = await deleteClient(send('DELETE', `/api/clients/${withDocs.id}`, tiendaCookie), P(withDocs.id));
    check(tiendaDelete.status === 403, 'TIENDA no puede borrar clientes (403)');

    /* ---------- 3. Solicitud del portal (maquila) con cortes estimados ---------- */
    const portalQuote = await createQuotationFromInput({
      clientName: `ZZ-E2E Portal ${stamp}`,
      finish: 'BLANCO',
      applyDistributor: false,
      items: [],
      kind: 'MAQUILA',
      source: 'PORTAL',
      cutsEstimated: true,
      maquilaPieces: [{ name: 'Puerta', qty: 2, length: 500, width: 300, materialId: board.id, bandL1: true }],
    });
    check(portalQuote.status === 'SOLICITUD' && portalQuote.cutsEstimated === true, 'la solicitud del portal nace como Solicitud con cortes estimados');
    const pId = portalQuote.id;
    const formalize = await patchQuotation(send('PATCH', `/api/quotations/${pId}`, adminCookie, { status: 'ENVIADA' }), P(pId));
    check(formalize.status === 400 && String((await body(formalize)).error).includes('pasadas de sierra reales'), 'no se formaliza con cortes estimados (400 y pide las pasadas reales)');
    const pOrder = await orderRoute(send('POST', `/api/quotations/${pId}/order`, adminCookie), P(pId));
    check(pOrder.status === 400, 'tampoco se convierte en pedido con cortes estimados (400)');
    const pCancel = await patchQuotation(send('PATCH', `/api/quotations/${pId}`, adminCookie, { status: 'CANCELADA' }), P(pId));
    check(pCancel.status === 200, 'la solicitud sí se puede cancelar (200)');
    const pRevive = await patchQuotation(send('PATCH', `/api/quotations/${pId}`, adminCookie, { status: 'SOLICITUD' }), P(pId));
    check(pRevive.status === 400, 'una solicitud cancelada no vuelve a Solicitud: se cancela de forma definitiva (400)');

    /* ---------- 4. Maquila de tienda: pedido directo y duplicado con despiece ---------- */
    const carpintero = await newClient(`ZZ-E2E Carpintero ${stamp}`, 'CARPINTERO');
    const maq = await body(
      await createQuotation(
        send('POST', '/api/quotations', adminCookie, {
          clientId: carpintero.id,
          clientName: carpintero.name,
          kind: 'MAQUILA',
          finish: 'BLANCO',
          applyDistributor: false,
          items: [],
          maquilaPieces: [
            { name: 'Lateral', qty: 4, length: 720, width: 350, materialId: board.id, bandL1: true, bandA1: true },
            { name: 'Repisa', qty: 2, length: 350, width: 320, materialId: board.id },
          ],
          cutQty: 12,
          cutsAreReal: true,
        })
      )
    );
    check(maq.status === 'BORRADOR' && maq.maquilaPieces?.length === 2 && maq.cutsEstimated === false, `maquila por despiece guardada con pasadas reales (${maq.folio})`);
    const maqOrder = await orderRoute(send('POST', `/api/quotations/${maq.id}/order`, adminCookie), P(maq.id));
    const maqOrderBody = await body(maqOrder);
    check(maqOrder.status === 200 && maqOrderBody.status === 'PRODUCCION', 'un borrador de maquila se convierte en pedido en un solo paso (200, En Producción)');
    check((await db.client.findUniqueOrThrow({ where: { id: carpintero.id } })).stage === 'GANADO', 'el carpintero queda en Ganado al vendérsele maquila');

    const maq2 = await body(
      await createQuotation(
        send('POST', '/api/quotations', adminCookie, {
          clientId: carpintero.id,
          clientName: carpintero.name,
          kind: 'MAQUILA',
          finish: 'BLANCO',
          applyDistributor: false,
          items: [],
          maquilaPieces: [{ name: 'Frente', qty: 3, length: 600, width: 400, materialId: board.id, bandL1: true }],
          cutQty: 9,
          cutsAreReal: true,
        })
      )
    );
    const dup = await duplicateRoute(send('POST', `/api/quotations/${maq2.id}/duplicate`, tiendaCookie), P(maq2.id));
    const dupBody = await body(dup);
    check(dup.status === 201, 'duplicar una maquila responde 201');
    check(dupBody.maquilaPieces?.length === maq2.maquilaPieces?.length, 'la copia conserva las piezas del despiece', `${dupBody.maquilaPieces?.length} piezas`);
    const sameLines = JSON.stringify(dupBody.maquilaLines?.map((l: Json) => [l.materialId, l.sheetsQty, l.edgeBandMl])) === JSON.stringify(maq2.maquilaLines?.map((l: Json) => [l.materialId, l.sheetsQty, l.edgeBandMl]));
    check(sameLines, 'la copia conserva las hojas y la cintilla del original');
    check(dupBody.cutQty === maq2.cutQty && dupBody.cutsEstimated === false, 'la copia conserva las pasadas reales');
    check(dupBody.status === 'BORRADOR' && !dupBody.orderCode, 'la copia nace como Borrador sin código de pedido');

    /* ---------- 5. Mueble activo / retirado ---------- */
    const furnitureInput = (code: string) => ({
      code,
      name: `ZZ-E2E Mueble ${code}`,
      category: 'Otro',
      width: 600,
      height: 720,
      depth: 350,
      appliesCountertop: false,
      countertopWidthM: 0,
      pieces: [{ name: 'Lateral', qty: 2, length: 720, width: 350, materialId: board.id }],
      hardware: [],
    });
    const createFurniture = async (code: string) => {
      const res = await createFurnitureRoute(send('POST', '/api/furniture', adminCookie, furnitureInput(code)));
      const f = await body(res);
      if (res.status !== 201) throw new Error(`No se pudo crear el mueble temporal: ${JSON.stringify(f)}`);
      return f;
    };
    tempFurniture = await createFurniture(`ZZ-E2E-LIBRE-${stamp}`);
    check(tempFurniture.active === true, 'un mueble nuevo nace activo');
    const retire = await patchFurniture(send('PATCH', `/api/furniture/${tempFurniture.id}`, adminCookie, { active: false }), P(tempFurniture.id));
    check(retire.status === 200 && (await body(retire)).active === false, 'el mueble se retira del catálogo (PATCH)');
    const edited = await putFurniture(
      send('PUT', `/api/furniture/${tempFurniture.id}`, adminCookie, { ...furnitureInput(`ZZ-E2E-LIBRE-${stamp}`), name: 'ZZ-E2E Mueble editado' }),
      P(tempFurniture.id)
    );
    const editedBody = await body(edited);
    check(edited.status === 200 && editedBody.active === false && editedBody.name === 'ZZ-E2E Mueble editado', 'editar un mueble retirado lo guarda sin reactivarlo', `${edited.status} ${JSON.stringify(editedBody).slice(0, 160)}`);
    const fetched = await getFurniture(new NextRequest(`${BASE}/api/furniture/${tempFurniture.id}`, { headers: { cookie: tiendaCookie } }), P(tempFurniture.id));
    check(fetched.status === 200 && (await body(fetched)).active === false, 'el detalle del mueble reporta activo = false');
    const badPatch = await patchFurniture(send('PATCH', `/api/furniture/${tempFurniture.id}`, adminCookie, { active: 'no' }), P(tempFurniture.id));
    check(badPatch.status === 400, 'PATCH de mueble exige { active: boolean } (400)');
    const tiendaRetire = await patchFurniture(send('PATCH', `/api/furniture/${tempFurniture.id}`, tiendaCookie, { active: false }), P(tempFurniture.id));
    check(tiendaRetire.status === 403, 'TIENDA no puede retirar muebles (403)');
    const gone = await deleteFurniture(send('DELETE', `/api/furniture/${tempFurniture.id}`, adminCookie), P(tempFurniture.id));
    check(gone.status === 200 && (await body(gone)).deactivated === false && (await db.furniture.findUnique({ where: { id: tempFurniture.id } })) === null, 'un mueble nunca cotizado sí se borra');

    usedFurniture = await createFurniture(`ZZ-E2E-USADO-${stamp}`);
    await createQuotation(send('POST', '/api/quotations', adminCookie, { clientName: `ZZ-E2E Ocasional ${stamp}`, finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: usedFurniture.id, qty: 1 }] }));
    const delUsed = await deleteFurniture(send('DELETE', `/api/furniture/${usedFurniture.id}`, adminCookie), P(usedFurniture.id));
    const delUsedBody = await body(delUsed);
    check(delUsed.status === 200 && delUsedBody.deactivated === true, 'un mueble ya cotizado no se borra: se retira del catálogo');
    check((await db.furniture.findUnique({ where: { id: usedFurniture.id } })) !== null, 'el mueble retirado sigue en la base (sus cotizaciones lo necesitan)');
    const revive = await patchFurniture(send('PATCH', `/api/furniture/${usedFurniture.id}`, adminCookie, { active: true }), P(usedFurniture.id));
    check(revive.status === 200 && (await body(revive)).active === true, 'un mueble retirado se puede reactivar');

    /* ---------- 6. Material en uso y acabado sin material ---------- */
    tempMaterial = (await db.material.create({ data: { name: `ZZ-E2E Tablero ${ts}`, type: 'TABLERO', costPerM2: 100, sheetCost: 900, sheetWidth: 1830, sheetLength: 2440, active: true } })) as unknown as Json;
    await createQuotation(
      send('POST', '/api/quotations', adminCookie, {
        clientName: `ZZ-E2E Maquilado ${stamp}`,
        kind: 'MAQUILA',
        finish: 'BLANCO',
        applyDistributor: false,
        items: [],
        maquilaLines: [{ materialId: tempMaterial.id, sheetsQty: 2, edgeBandMl: 4 }],
        cutQty: 3,
      })
    );
    const delMaterial = await deleteMaterial(send('DELETE', `/api/materials/${tempMaterial.id}`, adminCookie), P(tempMaterial.id));
    const delMaterialBody = await body(delMaterial);
    check(delMaterial.status === 200 && delMaterialBody.deactivated === true, 'un material usado por una maquila no se borra: se desactiva');
    check((await db.material.findUnique({ where: { id: tempMaterial.id } }))?.active === false, 'el material sigue en la base, desactivado');

    const noMaterial = await createProfile(send('POST', '/api/finish-profiles', adminCookie, { name: `ZZ-E2E Acabado ${ts}`, usePieceMaterials: false }));
    check(noMaterial.status === 400, 'no se crea un acabado sin material de cuerpo y frentes (400)');
    const goodProfile = await createProfile(
      send('POST', '/api/finish-profiles', adminCookie, { name: `ZZ-E2E Acabado ${ts}`, usePieceMaterials: false, bodyMaterialId: board.id, frontMaterialId: board.id })
    );
    const goodProfileBody = await body(goodProfile);
    tempProfileId = goodProfileBody.id ?? null;
    check(goodProfile.status === 201, 'con ambos materiales sí se crea el acabado (201)');

    /* ---------- 7. Configuración, usuarios y subida de imagen ---------- */
    const badFactor = await putSettings(send('PUT', '/api/settings', adminCookie, { saleFactor: 0 }));
    check(badFactor.status === 400 && String((await body(badFactor)).error).includes('factor de venta'), 'el factor de venta no puede ser 0 (400 y lo dice)');
    const badIva = await putSettings(send('PUT', '/api/settings', adminCookie, { ivaRate: 16 }));
    check(badIva.status === 400, 'la tasa de IVA va en decimal (16 se rechaza)');
    const nanFactor = await putSettings(send('PUT', '/api/settings', adminCookie, { saleFactor: 'abc' }));
    check(nanFactor.status === 400 && (await db.settings.findUniqueOrThrow({ where: { id: 'default' } })).saleFactor === settingsBefore.saleFactor, 'un texto en el factor de venta se rechaza y no se guarda');
    const sameSettings = await putSettings(send('PUT', '/api/settings', adminCookie, { saleFactor: settingsBefore.saleFactor, ivaRate: settingsBefore.ivaRate }));
    check(sameSettings.status === 200, 'una configuración válida se guarda (200)');
    const tiendaSettings = await putSettings(send('PUT', '/api/settings', tiendaCookie, { saleFactor: 6.7 }));
    check(tiendaSettings.status === 403, 'TIENDA no cambia la configuración (403)');

    const noContact = await patchUser(send('PATCH', `/api/users/${tiendaUser.id}`, adminCookie, { email: '', phone: '' }), P(tiendaUser.id));
    check(noContact.status === 400, 'un usuario no puede quedar sin correo ni teléfono (400)');

    const fd = new FormData();
    fd.append('file', new Blob([PNG_1X1], { type: 'image/png' }), 'mueble.png');
    const uploaded = await upload(new NextRequest(`${BASE}/api/upload`, { method: 'POST', headers: { cookie: adminCookie }, body: fd }));
    const uploadedBody = await body(uploaded);
    const savedPath = join(process.cwd(), 'public', uploadedBody.url ?? 'x');
    if (uploadedBody.url) createdFiles.push(savedPath);
    check(uploaded.status === 201 && String(uploadedBody.url).startsWith('/uploads/muebles/'), 'la imagen del mueble se sube (201 + URL pública)', uploadedBody.url);
    check(existsSync(savedPath), 'el archivo quedó guardado en disco');
    const tiendaUpload = await upload(new NextRequest(`${BASE}/api/upload`, { method: 'POST', headers: { cookie: tiendaCookie }, body: fd }));
    check(tiendaUpload.status === 403, 'TIENDA no sube imágenes (403)');
    const textFd = new FormData();
    textFd.append('file', new Blob([Buffer.from('hola, esto no es una imagen')], { type: 'image/png' }), 'falso.png');
    const notImage = await upload(new NextRequest(`${BASE}/api/upload`, { method: 'POST', headers: { cookie: adminCookie }, body: textFd }));
    check(notImage.status === 400, 'un archivo que no es imagen se rechaza por su contenido (400)');

    /* ---------- 8. Fecha de seguimiento (ida y vuelta) ---------- */
    const followed = await newClient(`ZZ-E2E Seguimiento ${stamp}`);
    const logged = await createInteraction(send('POST', `/api/clients/${followed.id}/interactions`, adminCookie, { type: 'LLAMADA', content: 'Llamada de prueba', nextFollowUpAt: '2026-12-20' }), P(followed.id));
    const loggedBody = await body(logged);
    check(logged.status === 201 && loggedBody.client?.nextFollowUpAt === '2026-12-20T12:00:00.000Z', 'el seguimiento se agenda para el día capturado, sin correrse un día');
    const history = await body(await listInteractions(new NextRequest(`${BASE}/api/clients/${followed.id}/interactions`, { headers: { cookie: tiendaCookie } }), P(followed.id)));
    check(Array.isArray(history) && history.length === 1, 'la ficha lista la interacción registrada');
  } finally {
    /* ---------- Limpieza ---------- */
    for (const f of createdFiles) if (existsSync(f)) unlinkSync(f);
    await db.quotation.deleteMany({ where: { OR: [{ clientId: { in: clientIds } }, { clientName: { startsWith: 'ZZ-E2E' } }] } });
    await db.interaction.deleteMany({ where: { client: { name: { startsWith: 'ZZ-E2E' } } } });
    await db.cutPlan.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.user.deleteMany({ where: { email: { startsWith: 'zz-e2e-tienda-' } } });
    await db.client.deleteMany({ where: { name: { startsWith: 'ZZ-E2E' } } });
    await db.furniture.deleteMany({ where: { code: { startsWith: 'ZZ-E2E-' } } });
    await db.material.deleteMany({ where: { name: { startsWith: 'ZZ-E2E Tablero' } } });
    if (tempProfileId) await db.finishProfile.deleteMany({ where: { id: tempProfileId } });
    await db.settings.update({ where: { id: 'default' }, data: settingsBefore });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }

  if (failures) {
    console.error(`\n${failures} verificaciones fallaron (${passed} ok)`);
    process.exit(1);
  }
  console.log(`\nE2E FLUJOS INTERNOS COMPLETO — ${passed} verificaciones OK`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
