/* E2E: entregas parciales por pedido. Pendientes por línea, sobreentrega, reintentos y carreras,
   ajustes enlazados, piezas con cantidad mayor a uno, revisión del pedido, cancelación y que entregar
   no toca lo financiero. Datos temporales ZZ-E2E que se borran. Ejecutar contra una COPIA:
     DATABASE_URL=file:/tmp/copia.db bun scripts/e2e-entregas.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { deliveryProgress } from '@/lib/deliveries';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PUT, PATCH, DELETE } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { GET as listPaymentsRoute, POST as postPayment } from '@/app/api/quotations/[id]/payments/route';
import { GET as listDeliveries, POST as postDelivery } from '@/app/api/quotations/[id]/deliveries/route';
import { POST as adjustRoute } from '@/app/api/quotations/[id]/deliveries/[deliveryId]/adjust/route';
import { GET as pdfRoute } from '@/app/api/quotations/[id]/deliveries/[deliveryId]/pdf/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una COPIA (DATABASE_URL=file:/ruta/copia.db)');
  process.exit(2);
}

type Json = Record<string, any>;
let failures = 0;
let passed = 0;
function check(cond: boolean, msg: string, extra = '') {
  if (cond) { passed++; console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`); }
  else { failures++; console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`); }
}
const P = (id: string) => ({ params: Promise.resolve({ id }) });
const PD = (id: string, deliveryId: string) => ({ params: Promise.resolve({ id, deliveryId }) });
const req = (method: string, path: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const json = async (res: Response): Promise<Json> => ((await res.json().catch(() => null)) ?? {}) as Json;
const today = () => new Date().toISOString().slice(0, 10);

async function main() {
  const stamp = String(Date.now()).slice(-7);
  const mk = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE', tag: string) => {
    const u = await db.user.create({
      data: { name: `ZZ-E2E ${tag}`, email: `zz-e2e-ent-${tag}-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role },
    });
    return `nahu_session=${await createSession({ id: u.id, role, passwordHash: u.passwordHash })}`;
  };
  const cookie = await mk('TIENDA', 'tienda');
  const adminCookie = await mk('ADMIN', 'admin');
  const portalCookie = await mk('CLIENTE', 'cliente');
  const furniture = await db.furniture.findFirst({ where: { active: true, pieces: { some: {} } }, orderBy: { order: 'asc' } });
  const furniture2 = await db.furniture.findFirst({ where: { active: true, pieces: { some: {} }, id: { not: furniture?.id } }, orderBy: { order: 'asc' } });
  if (!furniture || !furniture2) throw new Error('Se necesitan al menos dos muebles en la base');
  const board = await db.material.findFirstOrThrow({ where: { type: 'TABLERO', active: true } });
  const furnKey = `M:${furniture.id}`;

  const newOrder = async (qty = 2) => {
    const q = await json(await createQuotation(req('POST', '/api/quotations', cookie, { clientName: 'ZZ-E2E Entregas', finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty }] })));
    const o = await json(await orderRoute(req('POST', `/api/quotations/${q.id}/order`, cookie), P(q.id)));
    return { id: q.id as string, total: o.totalWithIva as number };
  };
  const deliver = async (id: string, body: Json, who: string | null = cookie) => {
    const res = await postDelivery(req('POST', `/api/quotations/${id}/deliveries`, who, body), P(id));
    return { status: res.status, json: await json(res) };
  };
  const base = (lines: { key: string; qty: number }[], extra: Json = {}) => ({ lines, receiverName: 'Ana Pérez', mode: 'TALLER', ...extra });
  const progressOf = async (id: string) => (await json(await listDeliveries(req('GET', `/api/quotations/${id}/deliveries`, cookie), P(id)))).progress as Json;
  const adjust = async (id: string, deliveryId: string, body: Json) => {
    const res = await adjustRoute(req('POST', `/api/quotations/${id}/deliveries/${deliveryId}/adjust`, cookie, body), PD(id, deliveryId));
    return { status: res.status, json: await json(res) };
  };

  try {
    /* ---------- 0. Cálculo puro ---------- */
    const ordered = [{ key: 'a', label: 'A', ordered: 3 }, { key: 'b', label: 'B', ordered: 2 }];
    const none = deliveryProgress(ordered, []);
    check(none.status === 'SIN_ENTREGAS' && none.totalPending === 5, 'sin entregas: todo pendiente');
    const part = deliveryProgress(ordered, [{ kind: 'ENTREGA', lines: [{ lineKey: 'a', label: 'A', qty: 2 }] }]);
    check(part.status === 'PARCIAL' && part.lines[0].pending === 1 && part.lines[1].pending === 2, 'una entrega parcial reduce los pendientes por línea');
    const full = deliveryProgress(ordered, [
      { kind: 'ENTREGA', lines: [{ lineKey: 'a', label: 'A', qty: 3 }, { lineKey: 'b', label: 'B', qty: 2 }] },
    ]);
    check(full.status === 'COMPLETA' && full.totalPending === 0, 'todo entregado: estado completo');
    const adj = deliveryProgress(ordered, [
      { kind: 'ENTREGA', lines: [{ lineKey: 'a', label: 'A', qty: 3 }] },
      { kind: 'AJUSTE', lines: [{ lineKey: 'a', label: 'A', qty: 3 }] },
    ]);
    check(adj.status === 'SIN_ENTREGAS' && adj.lines[0].pending === 3, 'un ajuste devuelve lo entregado a pendiente');
    const rem = deliveryProgress(ordered, [{ kind: 'ENTREGA', lines: [{ lineKey: 'z', label: 'Z', qty: 1 }] }]);
    check(rem.removed.length === 1 && rem.removed[0].key === 'z' && rem.status === 'PARCIAL', 'lo entregado de una línea que ya no está se reporta aparte');
    const exc = deliveryProgress([{ key: 'a', label: 'A', ordered: 1 }, { key: 'b', label: 'B', ordered: 1 }], [{ kind: 'ENTREGA', lines: [{ lineKey: 'a', label: 'A', qty: 3 }] }]);
    check(exc.lines[0].excess === 2 && exc.lines[0].pending === 0 && exc.status === 'PARCIAL' && exc.totalDelivered === 1, 'lo entregado de más no compensa lo que falta en otra línea');
    check(deliveryProgress([], []).status === 'SIN_ENTREGAS', 'un pedido sin líneas no está completo');

    /* ---------- 1. Solo un pedido; permisos y validaciones ---------- */
    const draftQ = await json(await createQuotation(req('POST', '/api/quotations', cookie, { clientName: 'ZZ-E2E Entregas', finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty: 1 }] })));
    check((await deliver(draftQ.id, base([{ key: furnKey, qty: 1 }]))).status === 400, 'una cotización que no es pedido no recibe entregas (400)');
    const order = await newOrder(2);
    const { id } = order;
    check((await deliver(id, base([{ key: furnKey, qty: 1 }]), null)).status === 401, 'sin sesión no se registran entregas (401)');
    check((await deliver(id, base([{ key: furnKey, qty: 1 }]), portalCookie)).status === 403, 'el portal no registra entregas (403)');
    const p0 = await progressOf(id);
    check(p0.lines.length === 1 && p0.lines[0].key === furnKey && p0.lines[0].ordered === 2 && p0.status === 'SIN_ENTREGAS', 'el pedido ofrece una línea con 2 piezas por entregar', JSON.stringify(p0.lines.map((l: Json) => [l.key === furnKey, l.ordered])));
    const bad: [string, Json][] = [
      ['sin líneas', base([])],
      ['cantidad cero', base([{ key: furnKey, qty: 0 }])],
      ['cantidad negativa', base([{ key: furnKey, qty: -1 }])],
      ['cantidad decimal', base([{ key: furnKey, qty: 1.5 }])],
      ['cantidad como texto', base([{ key: furnKey, qty: '1' as unknown as number }])],
      ['línea repetida', base([{ key: furnKey, qty: 1 }, { key: furnKey, qty: 1 }])],
      ['sin quien recibe', { lines: [{ key: furnKey, qty: 1 }], receiverName: '  ', mode: 'TALLER' }],
      ['modalidad inventada', { ...base([{ key: furnKey, qty: 1 }]), mode: 'DRON' }],
      ['domicilio sin dirección', { ...base([{ key: furnKey, qty: 1 }]), mode: 'DOMICILIO' }],
      ['fecha futura', base([{ key: furnKey, qty: 1 }], { deliveredAt: '2099-01-01' })],
      ['fecha imposible', base([{ key: furnKey, qty: 1 }], { deliveredAt: '2026-02-30' })],
      ['observaciones larguísimas', base([{ key: furnKey, qty: 1 }], { notes: 'x'.repeat(400) })],
      ['línea que no es del pedido', base([{ key: 'M:inexistente', qty: 1 }])],
      ['instalación como texto', base([{ key: furnKey, qty: 1 }], { installation: 'sí' })],
    ];
    for (const [name, b] of bad) check((await deliver(id, b)).status === 400, `se rechaza: ${name} (400)`);
    check((await db.delivery.count({ where: { quotationId: id } })) === 0, 'ninguna entrada inválida deja una entrega');

    /* ---------- 2. Entrega parcial y total; sobreentrega ---------- */
    const payBefore = await json(await listPaymentsRoute(req('GET', `/api/quotations/${id}/payments`, cookie), P(id)));
    const qBefore = await db.quotation.findUniqueOrThrow({ where: { id }, select: { status: true, totalWithIva: true, rev: true } });
    const d1 = await deliver(id, base([{ key: furnKey, qty: 1 }], { deliveredAt: '2026-12-01', notes: 'Recoge el cliente', installation: true, mode: 'DOMICILIO', address: 'Calle 1 #23, Puerto Vallarta' }));
    check(d1.status === 201 && d1.json.delivery.kind === 'ENTREGA', 'la primera entrega parcial se registra (201)');
    check(d1.json.delivery.deliveredAt === '2026-12-01T12:00:00.000Z', 'la fecha se guarda a mediodía UTC (sin cambio de día por zona horaria)', d1.json.delivery.deliveredAt);
    check(d1.json.delivery.orderRev === qBefore.rev && d1.json.delivery.installation === true && d1.json.delivery.address === 'Calle 1 #23, Puerto Vallarta', 'la entrega guarda revisión, instalación y dirección');
    check(d1.json.progress.status === 'PARCIAL' && d1.json.progress.lines[0].pending === 1 && d1.json.progress.lines[0].delivered === 1, 'tras entregar 1 de 2 quedan 1 pendiente (parcial)');
    const over = await deliver(id, base([{ key: furnKey, qty: 2 }]));
    check(over.status === 400 && String(over.json.error).includes('solo faltan 1'), 'no se entregan 2 si solo falta 1: sobreentrega (400)', String(over.json.error));
    check((await db.delivery.count({ where: { quotationId: id } })) === 1, 'la sobreentrega rechazada no deja registro');
    const d2 = await deliver(id, base([{ key: furnKey, qty: 1 }], { receiverName: 'Luis Gómez' }));
    check(d2.status === 201 && d2.json.progress.status === 'COMPLETA' && d2.json.progress.totalPending === 0, 'entregar lo que falta deja el pedido completo');
    check((await deliver(id, base([{ key: furnKey, qty: 1 }]))).status === 400, 'un pedido completo no admite más entregas (400)');

    /* ---------- 3. Entregar no modifica lo financiero ni el estado del pedido ---------- */
    const qAfter = await db.quotation.findUniqueOrThrow({ where: { id }, select: { status: true, totalWithIva: true, rev: true } });
    const payAfter = await json(await listPaymentsRoute(req('GET', `/api/quotations/${id}/payments`, cookie), P(id)));
    check(qAfter.totalWithIva === qBefore.totalWithIva && qAfter.status === qBefore.status && qAfter.rev === qBefore.rev, 'entregar no cambia el total, el estado ni la revisión del pedido');
    check(JSON.stringify(payAfter.summary) === JSON.stringify(payBefore.summary), 'entregar no cambia el saldo ni los cobros');
    check((await db.payment.count({ where: { quotationId: id } })) === 0, 'entregar no crea cobros');

    /* ---------- 4. Ajustes enlazados ---------- */
    const noReason = await adjust(id, d1.json.delivery.id, {});
    check(noReason.status === 400, 'un ajuste sin motivo se rechaza (400)');
    const adj1 = await adjust(id, d1.json.delivery.id, { reason: 'Se contó mal: eran piezas de otro pedido' });
    check(adj1.status === 201 && adj1.json.delivery.kind === 'AJUSTE' && adj1.json.delivery.adjustsId === d1.json.delivery.id, 'el ajuste se registra enlazado a la entrega (201)');
    check(adj1.json.progress.lines[0].pending === 1 && adj1.json.progress.status === 'PARCIAL', 'el ajuste devuelve esa pieza a pendiente');
    check((await db.delivery.count({ where: { id: d1.json.delivery.id } })) === 1, 'la entrega original no se borra');
    check((await adjust(id, d1.json.delivery.id, { reason: 'otra vez' })).status === 409, 'una entrega se ajusta una sola vez (409)');
    check((await adjust(id, adj1.json.delivery.id, { reason: 'x' })).status === 400, 'un ajuste no se vuelve a ajustar (400)');
    check((await adjust(id, 'inexistente', { reason: 'x' })).status === 404, 'ajustar una entrega inexistente da 404');
    const fixed = await deliver(id, base([{ key: furnKey, qty: 1 }], { receiverName: 'Ana Pérez' }));
    check(fixed.status === 201 && fixed.json.progress.status === 'COMPLETA', 'tras ajustar se registra la entrega correcta y el pedido queda completo');
    const listed = await json(await listDeliveries(req('GET', `/api/quotations/${id}/deliveries`, cookie), P(id)));
    check(listed.deliveries.length === 4, 'el historial conserva las 4 entregas y ajustes', String(listed.deliveries.length));
    check(listed.deliveries.find((d: Json) => d.id === d1.json.delivery.id)?.adjusted === true, 'la entrega ajustada queda marcada');

    /* ---------- 5. Reintentos y carreras ---------- */
    const orderB = await newOrder(2);
    const key = `ZZ-E2E-${stamp}-retry`;
    const r1 = await deliver(orderB.id, { ...base([{ key: furnKey, qty: 1 }]), idempotencyKey: key });
    const r2 = await deliver(orderB.id, { ...base([{ key: furnKey, qty: 1 }]), idempotencyKey: key });
    check(r1.status === 201 && r2.status === 200 && r2.json.replay === true && r2.json.delivery.id === r1.json.delivery.id, 'un reintento con la misma clave devuelve la entrega ya registrada (200)');
    check((await db.delivery.count({ where: { quotationId: orderB.id } })) === 1, 'el reintento no duplica la entrega');
    const orderC = await newOrder(1);
    check((await deliver(orderC.id, { ...base([{ key: furnKey, qty: 1 }]), idempotencyKey: key })).status === 409, 'la misma clave en otro pedido se rechaza (409)');
    const racers = await Promise.all([1, 2, 3].map((n) => deliver(orderB.id, { ...base([{ key: furnKey, qty: 1 }]), idempotencyKey: `${key}-race-${n}` })));
    const okCount = racers.filter((r) => r.status === 201).length;
    check(okCount === 1 && racers.filter((r) => r.status === 400).length === 2, 'tres entregas simultáneas de la última pieza: solo una procede, las otras son sobreentrega', racers.map((r) => r.status).join(','));
    check((await db.delivery.count({ where: { quotationId: orderB.id } })) === 2 && (await progressOf(orderB.id)).totalPending === 0, 'tras la carrera no hay sobreentrega');
    const target = (await db.delivery.findFirstOrThrow({ where: { quotationId: orderB.id, kind: 'ENTREGA' } })).id;
    const adjRace = await Promise.all([1, 2, 3].map(() => adjust(orderB.id, target, { reason: 'Carrera de ajustes' })));
    check(adjRace.filter((r) => r.status === 201).length === 1 && adjRace.filter((r) => r.status === 409).length === 2, 'tres ajustes simultáneos de la misma entrega: solo uno procede', adjRace.map((r) => r.status).join(','));

    /* ---------- 6. Revisión del pedido: la clave de línea es estable ---------- */
    const orderR = await newOrder(2);
    await deliver(orderR.id, base([{ key: furnKey, qty: 2 }]));
    const up = await PUT(req('PUT', `/api/quotations/${orderR.id}`, cookie, { clientName: 'ZZ-E2E Entregas', finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty: 3 }] }), P(orderR.id));
    check(up.status === 200, 'el pedido se revisa subiendo la cantidad a 3');
    let pr = await progressOf(orderR.id);
    check(pr.lines[0].ordered === 3 && pr.lines[0].delivered === 2 && pr.lines[0].pending === 1 && pr.status === 'PARCIAL', 'tras revisar, lo entregado se conserva y la pieza nueva queda pendiente');
    const lowered = await PUT(req('PUT', `/api/quotations/${orderR.id}`, cookie, { clientName: 'ZZ-E2E Entregas', finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty: 1 }] }), P(orderR.id));
    check(lowered.status === 200, 'el pedido se revisa bajando la cantidad a 1');
    pr = await progressOf(orderR.id);
    check(pr.lines[0].excess === 1 && pr.lines[0].pending === 0 && pr.status === 'COMPLETA', 'si se baja la cantidad, lo entregado de más se marca como excedente');
    const swapped = await PUT(req('PUT', `/api/quotations/${orderR.id}`, cookie, { clientName: 'ZZ-E2E Entregas', finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture2.id, qty: 1 }] }), P(orderR.id));
    check(swapped.status === 200, 'el pedido se revisa cambiando de mueble');
    pr = await progressOf(orderR.id);
    check(pr.removed.length === 1 && pr.removed[0].delivered === 2 && pr.lines[0].delivered === 0 && pr.status === 'PARCIAL', 'lo entregado del mueble que se quitó se reporta aparte y el nuevo queda pendiente');
    const gone = await deliver(orderR.id, base([{ key: furnKey, qty: 1 }]));
    check(gone.status === 400, 'no se entrega una línea que ya no está en el pedido (400)');

    /* ---------- 7. Maquila: piezas con cantidad > 1, recogida en taller, sin instalación ---------- */
    const mq = await json(await createQuotation(req('POST', '/api/quotations', cookie, {
      clientName: 'ZZ-E2E Maquila',
      finish: 'BLANCO',
      applyDistributor: false,
      items: [],
      kind: 'MAQUILA',
      maquilaPieces: [
        { name: 'Puerta', qty: 4, length: 500, width: 300, materialId: board.id, bandL1: true },
        { name: 'Frente', qty: 3, length: 600, width: 400, materialId: board.id },
      ],
      cutQty: 10,
      cutsAreReal: true,
    })));
    const mqOrder = await orderRoute(req('POST', `/api/quotations/${mq.id}/order`, cookie), P(mq.id));
    check(mqOrder.status === 200 || mqOrder.status === 201, 'se crea un pedido de maquila con 2 piezas distintas');
    const mp = await progressOf(mq.id);
    check(mp.lines.length === 2 && mp.totalOrdered === 7, 'la maquila ofrece una línea por pieza (4 + 3 = 7)', String(mp.totalOrdered));
    const puerta = mp.lines.find((l: Json) => String(l.label).startsWith('Puerta'));
    const frente = mp.lines.find((l: Json) => String(l.label).startsWith('Frente'));
    check((await deliver(mq.id, base([{ key: puerta.key, qty: 1 }], { installation: true }))).status === 400, 'una maquila no lleva instalación (400)');
    const m1 = await deliver(mq.id, base([{ key: puerta.key, qty: 3 }, { key: frente.key, qty: 1 }]));
    check(m1.status === 201 && m1.json.delivery.mode === 'TALLER' && m1.json.delivery.address === null, 'una maquila se recoge en taller sin dirección ni envío');
    check(m1.json.progress.totalPending === 3 && m1.json.progress.status === 'PARCIAL', 'entregar 3 puertas y 1 frente deja 3 por entregar');
    const mOver = await deliver(mq.id, base([{ key: puerta.key, qty: 2 }]));
    check(mOver.status === 400 && String(mOver.json.error).includes('solo faltan 1'), 'sobreentrega de piezas con cantidad > 1 se rechaza (400)', String(mOver.json.error));
    const multi = await deliver(mq.id, base([{ key: puerta.key, qty: 1 }, { key: frente.key, qty: 2 }]));
    check(multi.status === 201 && multi.json.progress.status === 'COMPLETA', 'completar las dos piezas en una entrega deja la maquila completa');

    /* ---------- 8. Documento de entrega (PDF) ---------- */
    const pdf = await pdfRoute(req('GET', `/x`, cookie), PD(id, d2.json.delivery.id));
    const bytes = Buffer.from(await pdf.arrayBuffer());
    check(pdf.status === 200 && (pdf.headers.get('content-type') ?? '').includes('pdf') && bytes.subarray(0, 4).toString() === '%PDF' && bytes.length > 1500, 'el documento de entrega se genera como PDF', `${bytes.length} bytes`);
    const pdfAdj = await pdfRoute(req('GET', `/x`, cookie), PD(id, adj1.json.delivery.id));
    check(pdfAdj.status === 200 && (pdfAdj.headers.get('content-disposition') ?? '').includes('ajuste-entrega'), 'un ajuste tiene su propio documento');
    const pdfMq = await pdfRoute(req('GET', `/x`, cookie), PD(mq.id, m1.json.delivery.id));
    check(pdfMq.status === 200, 'el documento de una maquila también se genera');
    check((await pdfRoute(req('GET', `/x`, cookie), PD(orderC.id, d2.json.delivery.id))).status === 404, 'la entrega de otro pedido no se descarga desde este (404)');
    check((await pdfRoute(req('GET', `/x`, portalCookie), PD(id, d2.json.delivery.id))).status === 403, 'el portal no descarga documentos de entrega (403)');

    /* ---------- 9. Pedido cancelado ---------- */
    const orderX = await newOrder(2);
    const x1 = await deliver(orderX.id, base([{ key: furnKey, qty: 1 }]));
    const cancel = await PATCH(req('PATCH', `/api/quotations/${orderX.id}`, cookie, { status: 'CANCELADA' }), P(orderX.id));
    check(cancel.status === 200, 'el pedido se cancela');
    check((await deliver(orderX.id, base([{ key: furnKey, qty: 1 }]))).status === 400, 'un pedido cancelado ya no recibe entregas (400)');
    const xAdj = await adjust(orderX.id, x1.json.delivery.id, { reason: 'Se devuelve la pieza por la cancelación' });
    check(xAdj.status === 201 && xAdj.json.progress.totalDelivered === 0, 'en un pedido cancelado sí se puede ajustar (devolución)');

    /* ---------- 10. Un pedido con entregas no se borra ---------- */
    check((await DELETE(req('DELETE', `/api/quotations/${orderX.id}`, adminCookie), P(orderX.id))).status === 409, 'un pedido con entregas no se borra (409)');
    check((await db.quotation.count({ where: { id: orderX.id } })) === 1, 'el pedido sigue ahí');
  } finally {
    await db.delivery.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } }, kind: 'AJUSTE' } });
    await db.delivery.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.payment.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.quotation.deleteMany({ where: { clientName: { startsWith: 'ZZ-E2E' } } });
    await db.user.deleteMany({ where: { email: { startsWith: 'zz-e2e-ent-' } } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }
  console.log(failures ? `\n${failures} FALLO(S), ${passed} OK` : `\nE2E ENTREGAS COMPLETO — ${passed} verificaciones OK`);
  if (failures) process.exitCode = 1;
}

void postPayment;
main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
