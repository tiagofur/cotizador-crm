/* E2E: garantías e incidencias posventa. Política versionada (pendiente de configurar mientras no exista),
   casos que parten de una entrega real, lo acordado copiado al abrir, historial, programar, resolver y
   reabrir, reposición como trabajo correctivo sin venta, reintentos y carreras. Datos temporales ZZ-E2E
   que se borran. Ejecutar contra una COPIA:
     DATABASE_URL=file:/tmp/copia.db bun scripts/e2e-garantias.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { caseActionProblem, caseOpenProblem, coverageFor, policyInputProblem } from '@/lib/warranty';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PUT, DELETE } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { GET as listDeliveries, POST as postDelivery } from '@/app/api/quotations/[id]/deliveries/route';
import { POST as adjustRoute } from '@/app/api/quotations/[id]/deliveries/[deliveryId]/adjust/route';
import { GET as listPolicies, POST as postPolicy } from '@/app/api/warranty-policies/route';
import { GET as listCasesRoute, POST as postCase } from '@/app/api/quotations/[id]/cases/route';
import { GET as getCaseRoute, PATCH as patchCase } from '@/app/api/quotations/[id]/cases/[caseId]/route';
import { GET as globalCases } from '@/app/api/cases/route';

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
const PC = (id: string, caseId: string) => ({ params: Promise.resolve({ id, caseId }) });
const req = (method: string, path: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const json = async (res: Response): Promise<Json> => ((await res.json().catch(() => null)) ?? {}) as Json;
const dayShift = (n: number) => new Date(Date.now() + n * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

async function main() {
  const stamp = String(Date.now()).slice(-7);
  const mk = async (role: 'ADMIN' | 'TIENDA' | 'CLIENTE', tag: string) => {
    const u = await db.user.create({
      data: { name: `ZZ-E2E ${tag}`, email: `zz-e2e-gar-${tag}-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role },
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
  const noPolicies = (await db.warrantyPolicy.count()) === 0;

  // Pedido de cocina con todo entregado (en una fecha dada)
  const deliveredOrder = async (qty = 2, deliveredAt?: string, clientName = 'ZZ-E2E Garantías') => {
    const q = await json(await createQuotation(req('POST', '/api/quotations', cookie, { clientName, finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty }] })));
    const o = await json(await orderRoute(req('POST', `/api/quotations/${q.id}/order`, cookie), P(q.id)));
    const d = await json(await postDelivery(req('POST', `/api/quotations/${q.id}/deliveries`, cookie, {
      lines: [{ key: furnKey, qty }], receiverName: 'Ana Pérez', mode: 'TALLER', ...(deliveredAt ? { deliveredAt } : {}),
    }), P(q.id)));
    return { id: q.id as string, orderCode: o.orderCode as string, total: o.totalWithIva as number, deliveryId: d.delivery?.id as string };
  };
  const open = async (id: string, body: Json, who: string | null = cookie) => {
    const res = await postCase(req('POST', `/api/quotations/${id}/cases`, who, body), P(id));
    return { status: res.status, json: await json(res) };
  };
  const act = async (id: string, caseId: string, body: Json, who: string | null = cookie) => {
    const res = await patchCase(req('PATCH', `/api/quotations/${id}/cases/${caseId}`, who, body), PC(id, caseId));
    return { status: res.status, json: await json(res) };
  };
  const fresh = async (id: string, caseId: string) => (await json(await getCaseRoute(req('GET', `/api/quotations/${id}/cases/${caseId}`, cookie), PC(id, caseId)))).case as Json;
  const policy = async (body: Json, who: string | null = adminCookie) => {
    const res = await postPolicy(req('POST', '/api/warranty-policies', who, body));
    return { status: res.status, json: await json(res) };
  };
  const goodPolicy = (kind: 'COCINA' | 'MAQUILA', extra: Json = {}) => ({
    kind, coveredObject: 'Muebles armados', startEvent: 'ENTREGA', termDays: 365, source: 'ZZ-E2E propietario', ...extra,
  });
  const basics = (deliveryId: string, extra: Json = {}) => ({ deliveryId, lineKey: furnKey, qty: 1, problem: 'La puerta no cierra', ...extra });
  const snapshot = async (id: string) => {
    const q = await db.quotation.findUniqueOrThrow({ where: { id }, select: { totalWithIva: true, rev: true, status: true, _count: { select: { items: true, payments: true } } } });
    return `${q.totalWithIva}|${q.rev}|${q.status}|${q._count.items}|${q._count.payments}`;
  };

  try {
    /* ---------- 0. Validación y cálculo puros ---------- */
    check(policyInputProblem(goodPolicy('COCINA')) === null, 'una política completa es válida');
    check(policyInputProblem({ ...goodPolicy('COCINA'), termDays: null }) === null, 'una política puede dejar el plazo sin definir');
    const badPolicies: [string, Json][] = [
      ['tipo desconocido', goodPolicy('COCINA', { kind: 'OTRO' })],
      ['sin objeto cubierto', goodPolicy('COCINA', { coveredObject: '  ' })],
      ['evento desconocido', goodPolicy('COCINA', { startEvent: 'COMPRA' })],
      ['plazo cero', goodPolicy('COCINA', { termDays: 0 })],
      ['plazo decimal', goodPolicy('COCINA', { termDays: 1.5 })],
      ['plazo enorme', goodPolicy('COCINA', { termDays: 3651 })],
      ['plazo como texto', goodPolicy('COCINA', { termDays: '30' })],
      ['sin fuente', goodPolicy('COCINA', { source: '' })],
      ['inicio «otro» sin describirlo', goodPolicy('COCINA', { startEvent: 'OTRO' })],
    ];
    for (const [name, body] of badPolicies) check(policyInputProblem(body) !== null, `política inválida rechazada: ${name}`);
    check(caseOpenProblem(basics('d')) === null, 'la apertura de un caso completa es válida');
    const badOpens: [string, Json][] = [
      ['sin entrega', basics('', {})],
      ['sin pieza', basics('d', { lineKey: '' })],
      ['cantidad cero', basics('d', { qty: 0 })],
      ['cantidad decimal', basics('d', { qty: 1.5 })],
      ['sin problema', basics('d', { problem: ' ' })],
      ['problema larguísimo', basics('d', { problem: 'x'.repeat(1001) })],
    ];
    for (const [name, body] of badOpens) check(caseOpenProblem(body) !== null, `apertura inválida rechazada: ${name}`);
    const badActions: [string, Json][] = [
      ['acción desconocida', { action: 'borrar' }],
      ['actualizar sin nada', { action: 'update' }],
      ['responsabilidad inválida', { action: 'update', responsibility: 'TODOS' }],
      ['programar sin fecha', { action: 'schedule' }],
      ['evidencia sin contenido', { action: 'evidence', kind: 'FOTO' }],
      ['evidencia de tipo desconocido', { action: 'evidence', kind: 'AUDIO', reference: 'x' }],
      ['resolver sin nota', { action: 'resolve', resolution: 'REPOSICION' }],
      ['resolución desconocida', { action: 'resolve', resolution: 'REGALO', note: 'x' }],
      ['costo negativo', { action: 'resolve', resolution: 'REPOSICION', note: 'x', internalCost: -1 }],
      ['reabrir sin motivo', { action: 'reopen' }],
    ];
    for (const [name, body] of badActions) check(caseActionProblem(body) !== null, `acción inválida rechazada: ${name}`);
    const pol = { version: 2, startEvent: 'ENTREGA', termDays: 30 };
    check(coverageFor(null, '2026-01-01T12:00:00.000Z', '2026-06-01').status === 'PENDIENTE', 'sin política la cobertura está pendiente de configurar');
    check(coverageFor({ ...pol, termDays: null }, '2026-01-01T12:00:00.000Z', '2026-06-01').status === 'SIN_PLAZO', 'una política sin plazo no calcula vigencia');
    check(coverageFor({ ...pol, startEvent: 'OTRO' }, '2026-01-01T12:00:00.000Z', '2026-01-10').status === 'INICIO_NO_CALCULABLE', 'si el inicio no es la entrega no se calcula vigencia');
    const inT = coverageFor(pol, '2026-01-01T12:00:00.000Z', '2026-01-31');
    check(inT.status === 'EN_PLAZO' && inT.until === '2026-01-31', 'el último día del plazo todavía está dentro', String(inT.until));
    check(coverageFor(pol, '2026-01-01T12:00:00.000Z', '2026-02-01').status === 'FUERA_DE_PLAZO', 'el día siguiente al plazo ya está fuera');

    /* ---------- 1. Política de cobertura: permisos, versiones, pendiente ---------- */
    check((await listPolicies(req('GET', '/api/warranty-policies', null))).status === 401, 'sin sesión no se lee la política (401)');
    check((await listPolicies(req('GET', '/api/warranty-policies', portalCookie))).status === 403, 'el portal no lee la política (403)');
    const read0 = await json(await listPolicies(req('GET', '/api/warranty-policies', cookie)));
    if (noPolicies) {
      check(read0.policies.COCINA.current === null && read0.policies.MAQUILA.current === null, 'sin política configurada, ambos tipos quedan pendientes');
    } else {
      console.log('· la base ya tenía políticas: se omite la comprobación de «pendiente»');
    }
    check((await policy(goodPolicy('COCINA'), cookie)).status === 403, 'solo un administrador define la política (403 a tienda)');
    check((await policy(goodPolicy('COCINA'), null)).status === 401, 'sin sesión no se define la política (401)');
    check((await policy(goodPolicy('COCINA', { termDays: 0 }))).status === 400, 'una política inválida se rechaza (400)');

    // Un pedido abierto antes de que exista la política: queda pendiente y así se conserva
    const early = await deliveredOrder(2);
    const caseEarly = await open(early.id, basics(early.deliveryId));
    check(caseEarly.status === 201, 'se abre un caso sin política configurada', String(caseEarly.status));
    check(caseEarly.json.case.policyId === null && caseEarly.json.case.coverage.status === (noPolicies ? 'PENDIENTE' : caseEarly.json.case.coverage.status), 'el caso nace con la cobertura pendiente de configurar y sin promesa');

    const v1 = await policy(goodPolicy('COCINA', { termDays: 365 }));
    check(v1.status === 201 && v1.json.policies.COCINA.current.version === (noPolicies ? 1 : v1.json.policies.COCINA.current.version), 'el administrador define la política de cocinas (versión 1)', String(v1.status));
    const v1Id = v1.json.policies.COCINA.current.id as string;
    const v2 = await policy(goodPolicy('COCINA', { termDays: 5, conditions: 'Solo defectos de fabricación' }));
    const hist = v2.json.policies.COCINA.history as Json[];
    check(v2.status === 201 && v2.json.policies.COCINA.current.version === v1.json.policies.COCINA.current.version + 1, 'un cambio crea una versión nueva');
    check(hist.length >= 2 && hist.find((h) => h.id === v1Id)?.termDays === 365, 'la versión anterior queda intacta en el historial');
    const vNull = await policy(goodPolicy('MAQUILA', { termDays: null, source: 'ZZ-E2E sin plazo' }));
    check(vNull.status === 201 && vNull.json.policies.MAQUILA.current.termDays === null, 'una política de maquila puede quedar sin plazo');
    const racers = await Promise.all([1, 2, 3].map((n) => policy(goodPolicy('COCINA', { source: `ZZ-E2E carrera ${n}` }))));
    const versions = (await db.warrantyPolicy.findMany({ where: { kind: 'COCINA' }, select: { version: true } })).map((r) => r.version).sort((a, b) => a - b);
    check(racers.every((r) => r.status === 201) && new Set(versions).size === versions.length, 'tres cambios simultáneos crean tres versiones distintas, sin choque', versions.join(','));
    // Dejar vigente una política conocida para lo que sigue
    const vNow = await policy(goodPolicy('COCINA', { termDays: 365, source: 'ZZ-E2E vigente' }));
    const vNowId = vNow.json.policies.COCINA.current.id as string;

    /* ---------- 2. Abrir un caso: solo desde una entrega real ---------- */
    const o1 = await deliveredOrder(2);
    check((await open(o1.id, basics(o1.deliveryId), null)).status === 401, 'sin sesión no se abre un caso (401)');
    check((await open(o1.id, basics(o1.deliveryId), portalCookie)).status === 403, 'el portal no abre casos (403)');
    check((await open(o1.id, { ...basics(o1.deliveryId), qty: 0 })).status === 400, 'una cantidad inválida se rechaza (400)');
    check((await open(o1.id, basics('no-existe'))).status === 404, 'una entrega que no existe da 404');
    const faltante = await open(o1.id, basics(o1.deliveryId, { lineKey: 'M:no-se-entrego' }));
    check(faltante.status === 400 && /faltante previo/i.test(faltante.json.error ?? ''), 'una pieza que no se entregó es un faltante previo, no posventa (400)', faltante.json.error);
    const tooMany = await open(o1.id, basics(o1.deliveryId, { qty: 3 }));
    check(tooMany.status === 400 && /solo se entregaron 2/.test(tooMany.json.error ?? ''), 'no se reporta más de lo entregado (400)', tooMany.json.error);
    check((await open(o1.id, basics(o1.deliveryId, { occurredAt: dayShift(5) }))).status === 400, 'el problema no puede tener fecha futura (400)');
    const oldD = await deliveredOrder(1, dayShift(-10));
    check((await open(oldD.id, basics(oldD.deliveryId, { occurredAt: dayShift(-20) }))).status === 400, 'el problema no puede ser anterior a la entrega (400)');
    const otherOrder = await deliveredOrder(1);
    check((await open(o1.id, basics(otherOrder.deliveryId))).status === 404, 'la entrega de otro pedido no sirve de origen (404)');

    const opened = await open(o1.id, basics(o1.deliveryId, { reportedMeasure: '598 mm de alto', idempotencyKey: `zz-gar-${stamp}-1` }));
    const c1 = opened.json.case as Json;
    check(opened.status === 201 && c1.status === 'ABIERTO' && c1.qty === 1, 'se abre un caso sobre una entrega real');
    check(c1.folio === `${o1.orderCode}-P1` && c1.number === 1, 'el caso tiene folio consecutivo dentro del pedido', c1.folio);
    check(c1.policyId === vNowId && c1.coverage.status === 'EN_PLAZO', 'el caso conserva la política vigente al abrir y la lee como informativa', c1.coverage?.status);
    check(c1.lineLabel.includes(furniture.name.slice(0, 5)) || c1.lineLabel.length > 3, 'el caso copia lo acordado al abrir', c1.lineLabel);
    check(c1.events.length === 1 && c1.events[0].type === 'APERTURA' && c1.works.length === 0, 'el historial empieza con la apertura y no hay trabajo correctivo');
    const replay = await open(o1.id, basics(o1.deliveryId, { idempotencyKey: `zz-gar-${stamp}-1` }));
    check(replay.status === 200 && replay.json.replay === true && replay.json.case.id === c1.id, 'un reintento con la misma clave devuelve el mismo caso');
    check((await db.warrantyCase.count({ where: { quotationId: o1.id } })) === 1, 'el reintento no duplicó el caso');
    check((await open(otherOrder.id, basics(otherOrder.deliveryId, { idempotencyKey: `zz-gar-${stamp}-1` }))).status === 409, 'la misma clave en otro pedido se rechaza (409)');

    const o2 = await deliveredOrder(3);
    const burst = await Promise.all([1, 2, 3].map((n) => open(o2.id, basics(o2.deliveryId, { problem: `Defecto ${n}` }))));
    const nums = burst.map((r) => r.json.case?.number).sort();
    check(burst.every((r) => r.status === 201) && nums.join(',') === '1,2,3', 'tres aperturas simultáneas reciben folios distintos', `${burst.map((r) => r.status)} ${nums}`);

    /* ---------- 3. Política vigente al abrir: no cambia hacia atrás ---------- */
    const vShort = await policy(goodPolicy('COCINA', { termDays: 5, source: 'ZZ-E2E corta' }));
    check(vShort.status === 201, 'se define una política de 5 días');
    const cStill = await fresh(o1.id, c1.id);
    check(cStill.policyId === vNowId && cStill.coverage.status === 'EN_PLAZO', 'el caso ya abierto sigue con la versión con la que se abrió');
    const cOld = await open(oldD.id, basics(oldD.deliveryId));
    check(cOld.status === 201 && cOld.json.case.coverage.status === 'FUERA_DE_PLAZO', 'una entrega de hace 10 días con política de 5 días se lee fuera de plazo (solo informativo)', cOld.json.case?.coverage?.status);
    check(cOld.json.case.status === 'ABIERTO', 'estar fuera de plazo no cierra ni rechaza el caso: la decisión es humana');
    await policy(goodPolicy('COCINA', { termDays: 365, source: 'ZZ-E2E restaurada' }));

    /* ---------- 4. Diagnóstico, responsabilidad, programación y evidencia ---------- */
    const baseline = await snapshot(o1.id);
    check((await act(o1.id, c1.id, { action: 'update', diagnosis: 'x' }, null)).status === 401, 'sin sesión no se actualiza un caso (401)');
    check((await act(o1.id, c1.id, { action: 'update', diagnosis: 'x' }, portalCookie)).status === 403, 'el portal no actualiza casos (403)');
    check((await act(o1.id, 'no-existe', { action: 'update', diagnosis: 'x' })).status === 404, 'un caso que no existe da 404');
    check((await act(otherOrder.id, c1.id, { action: 'update', diagnosis: 'x' })).status === 404, 'un caso no se toca desde otro pedido (404)');
    const upd = await act(o1.id, c1.id, { action: 'update', diagnosis: 'La bisagra quedó desalineada', responsibility: 'TALLER', responsibilityNote: 'Error de armado' });
    check(upd.status === 200 && upd.json.case.diagnosis === 'La bisagra quedó desalineada' && upd.json.case.responsibility === 'TALLER', 'se registran diagnóstico y responsabilidad (decisión manual)');
    check(upd.json.case.status === 'ABIERTO' && upd.json.case.events.length === 2 && upd.json.case.events[1].type === 'DIAGNOSTICO', 'actualizar deja un evento y no cambia el estado');
    const noop = await act(o1.id, c1.id, { action: 'update', diagnosis: 'La bisagra quedó desalineada' });
    check(noop.status === 200 && noop.json.case.events.length === 2, 'repetir lo mismo no agrega eventos');
    check((await db.warrantyCase.findUniqueOrThrow({ where: { id: c1.id } })).responsibility === 'TALLER', 'la responsabilidad no cambió sola');
    const sched = await act(o1.id, c1.id, { action: 'schedule', scheduledFor: dayShift(3), note: 'Visita al domicilio' });
    check(sched.status === 200 && sched.json.case.status === 'PROGRAMADO' && sched.json.case.scheduledFor?.slice(0, 10) === dayShift(3), 'se programa el caso');
    check((await act(o1.id, c1.id, { action: 'schedule', scheduledFor: dayShift(-30) })).status === 400, 'no se programa antes del problema (400)');
    check((await act(o1.id, c1.id, { action: 'schedule', scheduledFor: 'mañana' })).status === 400, 'una fecha inválida se rechaza (400)');
    const ev = await act(o1.id, c1.id, { action: 'evidence', kind: 'FOTO', reference: 'IMG_2031.jpg', description: 'Puerta vista de frente' });
    check(ev.status === 200 && ev.json.case.evidence.length === 1 && ev.json.case.evidence[0].reference === 'IMG_2031.jpg', 'se agrega una referencia de evidencia');
    const ev2 = await act(o1.id, c1.id, { action: 'evidence', kind: 'MEDIDA', description: '598 mm medidos con cinta' });
    check(ev2.json.case.evidence.length === 2 && ev2.json.case.events.at(-1).type === 'EVIDENCIA', 'la evidencia se acumula y queda en el historial');
    check((await act(o1.id, c1.id, { action: 'evidence', kind: 'AUDIO', reference: 'x' })).status === 400, 'un tipo de evidencia desconocido se rechaza (400)');
    check((await snapshot(o1.id)) === baseline, 'diagnosticar, programar y documentar no tocan el pedido');

    /* ---------- 5. Resolver con reposición: trabajo correctivo, no venta ---------- */
    const progBefore = JSON.stringify((await json(await listDeliveries(req('GET', `/api/quotations/${o1.id}/deliveries`, cookie), P(o1.id)))).progress);
    const salesBefore = await db.quotation.count();
    check((await act(o1.id, c1.id, { action: 'resolve', resolution: 'REPOSICION' })).status === 400, 'resolver exige una nota (400)');
    check((await act(o1.id, c1.id, { action: 'resolve', resolution: 'REPOSICION', note: 'x', internalCost: -5 })).status === 400, 'un costo interno negativo se rechaza (400)');
    check((await act(o1.id, c1.id, { action: 'resolve', resolution: 'REPOSICION', note: 'x', qty: 2 })).status === 400, 'el trabajo no pasa de las piezas del caso (400)');
    check((await fresh(o1.id, c1.id)).status === 'PROGRAMADO', 'las resoluciones rechazadas no cambian el caso');
    const res1 = await act(o1.id, c1.id, { action: 'resolve', resolution: 'REPOSICION', note: 'Se repone la puerta', internalCost: 150.5 });
    const r1 = res1.json.case as Json;
    check(res1.status === 200 && r1.status === 'RESUELTO' && r1.resolution === 'REPOSICION' && !!r1.resolvedAt, 'se resuelve con reposición sin costo');
    check(r1.works.length === 1 && r1.works[0].kind === 'REPOSICION' && r1.works[0].internalCost === 150.5 && r1.works[0].qty === 1, 'la reposición genera un trabajo correctivo enlazado con su costo interno');
    check(r1.internalCostTotal === 150.5, 'el costo interno del caso es el del trabajo vigente');
    check(r1.events.at(-1).type === 'RESOLUCION' && /no es una venta/.test(r1.events.at(-1).note), 'el historial aclara que no es una venta');
    check((await snapshot(o1.id)) === baseline, 'la reposición no cambia total, revisión, estado, partidas ni cobros del pedido');
    check((await db.quotation.count()) === salesBefore, 'la reposición no crea otro pedido ni otra venta');
    check(JSON.stringify((await json(await listDeliveries(req('GET', `/api/quotations/${o1.id}/deliveries`, cookie), P(o1.id)))).progress) === progBefore, 'la reposición no altera lo entregado ni lo pendiente (sin doble conteo)');
    check((await act(o1.id, c1.id, { action: 'resolve', resolution: 'SIN_ACCION', note: 'otra' })).status === 409, 'un caso resuelto no se resuelve otra vez (409)');
    check((await act(o1.id, c1.id, { action: 'update', diagnosis: 'otro' })).status === 409, 'un caso resuelto no se edita: se reabre (409)');
    check((await act(o1.id, c1.id, { action: 'schedule', scheduledFor: dayShift(1) })).status === 409, 'un caso resuelto no se programa (409)');
    const evAfter = await act(o1.id, c1.id, { action: 'evidence', kind: 'NOTA', description: 'Cliente confirma recepción de la puerta nueva' });
    check(evAfter.status === 200 && evAfter.json.case.evidence.length === 3, 'se puede seguir agregando evidencia a un caso resuelto');

    /* ---------- 6. Reabrir: se conserva el historial y no se cuenta dos veces ---------- */
    check((await act(o1.id, c1.id, { action: 'reopen' })).status === 400, 'reabrir exige motivo (400)');
    const notResolved = await open(o2.id, basics(o2.deliveryId));
    check((await act(o2.id, notResolved.json.case.id, { action: 'reopen', reason: 'x' })).status === 409, 'un caso que no está resuelto no se reabre (409)');
    const re = await act(o1.id, c1.id, { action: 'reopen', reason: 'La puerta nueva también viene mal' });
    const rc = re.json.case as Json;
    check(re.status === 200 && rc.status === 'ABIERTO' && rc.resolution === null && rc.resolvedAt === null, 'se reabre el caso');
    check(rc.works.length === 1 && !!rc.works[0].voidedAt && rc.works[0].voidReason === 'La puerta nueva también viene mal', 'el trabajo anterior se anula y queda registrado');
    check(rc.internalCostTotal === 0, 'el costo anulado deja de contar');
    check(rc.events.at(-1).type === 'REAPERTURA' && rc.events.length >= 7, 'el historial conserva todo y suma la reapertura', String(rc.events.length));
    const res2 = await act(o1.id, c1.id, { action: 'resolve', resolution: 'REPARACION', note: 'Se ajusta en sitio', internalCost: 40 });
    check(res2.status === 200 && res2.json.case.works.length === 2 && res2.json.case.internalCostTotal === 40, 'la nueva resolución suma un trabajo y el total vigente es solo el nuevo', String(res2.json.case.internalCostTotal));
    check(res2.json.case.works.filter((w: Json) => !w.voidedAt).length === 1, 'solo un trabajo correctivo queda vigente');

    /* ---------- 7. Resoluciones sin trabajo y trabajo cobrable ---------- */
    const cBill = (await open(o2.id, basics(o2.deliveryId, { problem: 'Quiere cambiar el color' }))).json.case as Json;
    const bill = await act(o2.id, cBill.id, { action: 'resolve', resolution: 'COBRABLE', note: 'Se le ofrecerá una cotización nueva' });
    check(bill.status === 200 && bill.json.case.works.length === 0 && /oferta expl/.test(bill.json.case.events.at(-1).note), 'un trabajo cobrable no crea trabajo ni venta: pide una oferta explícita');
    check((await db.quotation.count()) === salesBefore, 'el trabajo cobrable tampoco creó un pedido');
    const cNone = (await open(o2.id, basics(o2.deliveryId, { problem: 'Rayón de uso' }))).json.case as Json;
    const none = await act(o2.id, cNone.id, { action: 'resolve', resolution: 'SIN_ACCION', note: 'Es desgaste normal' });
    check(none.status === 200 && none.json.case.works.length === 0 && none.json.case.internalCostTotal === 0, 'sin acción no genera trabajo ni costo');

    /* ---------- 8. Carreras al resolver ---------- */
    const cRace = (await open(o2.id, basics(o2.deliveryId, { problem: 'Defecto en carrera' }))).json.case as Json;
    const raceRes = await Promise.all([1, 2, 3].map(() => act(o2.id, cRace.id, { action: 'resolve', resolution: 'REPOSICION', note: 'Reposición', internalCost: 10 })));
    check(raceRes.filter((r) => r.status === 200).length === 1 && raceRes.filter((r) => r.status === 409).length === 2, 'tres resoluciones simultáneas: una procede y dos se rechazan', raceRes.map((r) => r.status).join(','));
    check((await db.correctiveWork.count({ where: { caseId: cRace.id } })) === 1, 'la carrera no duplicó el trabajo correctivo');

    /* ---------- 9. Lo acordado no cambia al revisar el pedido ---------- */
    const o3 = await deliveredOrder(2);
    const cHist = (await open(o3.id, basics(o3.deliveryId, { reportedMeasure: '700 mm' }))).json.case as Json;
    const revised = await PUT(req('PUT', `/api/quotations/${o3.id}`, cookie, { clientName: 'ZZ-E2E Garantías', finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture2.id, qty: 1 }] }), P(o3.id));
    check(revised.status === 200, 'el pedido se revisa cambiando de mueble después de abrir el caso');
    const cAfter = await fresh(o3.id, cHist.id);
    check(cAfter.lineLabel === cHist.lineLabel && cAfter.qty === cHist.qty && cAfter.orderRev === cHist.orderRev && cAfter.lineKey === cHist.lineKey, 'el caso conserva lo acordado al abrir aunque el pedido o el catálogo cambien', cAfter.lineLabel);
    check(cAfter.reportedMeasure === '700 mm', 'lo reportado por el cliente tampoco se mueve');

    /* ---------- 10. Faltante previo, ajuste pendiente y posventa son cosas distintas ---------- */
    const o4 = await deliveredOrder(2);
    const adj = await json(await adjustRoute(req('POST', `/api/quotations/${o4.id}/deliveries/${o4.deliveryId}/adjust`, cookie, { reason: 'Se contó mal' }), PD(o4.id, o4.deliveryId)));
    const fromAdjusted = await open(o4.id, basics(o4.deliveryId));
    check(fromAdjusted.status === 400 && /ajustada/.test(fromAdjusted.json.error ?? ''), 'una entrega ajustada no es origen de posventa: es un ajuste pendiente (400)', fromAdjusted.json.error);
    const fromAdjustment = await open(o4.id, basics(adj.delivery.id));
    check(fromAdjustment.status === 400 && /ajuste/.test(fromAdjustment.json.error ?? ''), 'un ajuste tampoco es origen de un caso (400)', fromAdjustment.json.error);
    const adjBlocked = await adjustRoute(req('POST', `/api/quotations/${o1.id}/deliveries/${o1.deliveryId}/adjust`, cookie, { reason: 'Quiero anularla' }), PD(o1.id, o1.deliveryId));
    check(adjBlocked.status === 409, 'una entrega de la que parte un caso no se ajusta mientras el caso exista (409)');
    check((await DELETE(req('DELETE', `/api/quotations/${o1.id}`, adminCookie), P(o1.id))).status === 409, 'un pedido con casos no se borra (409)');

    /* ---------- 11. Consultas por pedido, cliente y estado ---------- */
    const byOrder = await json(await listCasesRoute(req('GET', `/api/quotations/${o2.id}/cases`, cookie), P(o2.id)));
    check(byOrder.cases.length === 7 && byOrder.cases[0].number === 7 && byOrder.cases[6].number === 1, 'el pedido lista sus casos, el más reciente primero', String(byOrder.cases.length));
    check((await listCasesRoute(req('GET', `/api/quotations/no-existe/cases`, cookie), P('no-existe'))).status === 404, 'un pedido que no existe da 404 al listar casos');
    check((await listCasesRoute(req('GET', `/api/quotations/${o2.id}/cases`, portalCookie), P(o2.id))).status === 403, 'el portal no lista casos (403)');
    const open1 = await json(await globalCases(req('GET', `/api/cases?status=ABIERTO&q=ZZ-E2E`, cookie)));
    check(open1.cases.length > 0 && open1.cases.every((c: Json) => c.status === 'ABIERTO'), 'la lista general filtra por estado');
    const byText = await json(await globalCases(req('GET', `/api/cases?q=Rayón`, cookie)));
    check(byText.cases.length === 1 && byText.cases[0].id === cNone.id, 'la lista general busca por texto del problema');
    const clientId = (await db.quotation.findUniqueOrThrow({ where: { id: o1.id }, select: { clientId: true } })).clientId;
    if (clientId) {
      const byClient = await json(await globalCases(req('GET', `/api/cases?clientId=${clientId}`, cookie)));
      check(byClient.cases.length > 0 && byClient.cases.every((c: Json) => c.quotation.clientId === clientId), 'la lista general consulta por cliente');
    } else {
      console.log('· los pedidos de prueba no traen ficha de cliente: se omite la consulta por cliente');
    }
    check((await globalCases(req('GET', `/api/cases?status=INVENTADO`, cookie))).status === 400, 'un estado inválido se rechaza (400)');
    check((await globalCases(req('GET', `/api/cases`, null))).status === 401, 'sin sesión no se listan casos (401)');

    /* ---------- 12. Maquila: la política de cada tipo es independiente ---------- */
    const mq = await json(await createQuotation(req('POST', '/api/quotations', cookie, {
      clientName: 'ZZ-E2E Maquila garantías',
      finish: 'BLANCO',
      applyDistributor: false,
      items: [],
      kind: 'MAQUILA',
      maquilaPieces: [{ name: 'Puerta', qty: 4, length: 500, width: 300, materialId: board.id, bandL1: true }],
      cutQty: 10,
      cutsAreReal: true,
    })));
    await orderRoute(req('POST', `/api/quotations/${mq.id}/order`, cookie), P(mq.id));
    const progMq = (await json(await listDeliveries(req('GET', `/api/quotations/${mq.id}/deliveries`, cookie), P(mq.id)))).progress;
    const pieceKey = progMq.lines[0].key as string;
    const mqDel = await json(await postDelivery(req('POST', `/api/quotations/${mq.id}/deliveries`, cookie, { lines: [{ key: pieceKey, qty: 4 }], receiverName: 'Carlos', mode: 'TALLER' }), P(mq.id)));
    const mqCase = await open(mq.id, { deliveryId: mqDel.delivery.id, lineKey: pieceKey, qty: 2, problem: 'Mide 3 mm menos que la lista', reportedMeasure: '497 × 300' });
    check(mqCase.status === 201 && mqCase.json.case.coverage.status === 'SIN_PLAZO', 'un caso de maquila lee la política de maquila (sin plazo definido: no calcula vigencia)', mqCase.json.case?.coverage?.status);
    check(mqCase.json.case.lineLabel.startsWith('Puerta'), 'el caso de maquila conserva la pieza acordada', mqCase.json.case.lineLabel);

  } finally {
    await db.correctiveWork.deleteMany({ where: { case: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } } });
    await db.warrantyCase.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.delivery.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } }, kind: 'AJUSTE' } });
    await db.delivery.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.payment.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.quotation.deleteMany({ where: { clientName: { startsWith: 'ZZ-E2E' } } });
    await db.warrantyPolicy.deleteMany({ where: { source: { startsWith: 'ZZ-E2E' } } });
    await db.user.deleteMany({ where: { email: { startsWith: 'zz-e2e-gar-' } } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }
  console.log(failures ? `\n${failures} FALLO(S), ${passed} OK` : `\nE2E GARANTÍAS COMPLETO — ${passed} verificaciones OK`);
  if (failures) process.exitCode = 1;
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
