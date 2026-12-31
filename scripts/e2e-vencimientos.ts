/* E2E: vencimientos de pago acordados. Reparto de lo cobrado del más antiguo al más nuevo,
   estados (cubierto, parcial, pendiente, vencido), reversas, suma máxima, cancelación y lista de vencidos.
   Datos temporales ZZ-E2E que se borran. Ejecutar contra una COPIA:
     DATABASE_URL=file:/tmp/copia.db bun scripts/e2e-vencimientos.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { dueSchedule, todayDay } from '@/lib/payments';
import { isTransientDbError, retryTransient, serialized } from '@/lib/server/serialize';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PATCH } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { POST as postPayment } from '@/app/api/quotations/[id]/payments/route';
import { POST as reverseRoute } from '@/app/api/quotations/[id]/payments/[paymentId]/reverse/route';
import { GET as listDues, POST as postDue } from '@/app/api/quotations/[id]/dues/route';
import { PUT as putDue, DELETE as deleteDue } from '@/app/api/quotations/[id]/dues/[dueId]/route';
import { GET as overdueRoute } from '@/app/api/payments/overdue/route';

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
const PD = (id: string, dueId: string) => ({ params: Promise.resolve({ id, dueId }) });
const PP = (id: string, paymentId: string) => ({ params: Promise.resolve({ id, paymentId }) });
const req = (method: string, path: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const json = async (res: Response): Promise<Json> => ((await res.json().catch(() => null)) ?? {}) as Json;
const round = (n: number) => Math.round(n * 100) / 100;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function main() {
  const today = todayDay();
  const stamp = String(Date.now()).slice(-7);
  const mk = async (role: 'TIENDA' | 'CLIENTE', tag: string) => {
    const u = await db.user.create({
      data: { name: `ZZ-E2E ${tag}`, email: `zz-e2e-ven-${tag}-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role },
    });
    return `nahu_session=${await createSession({ id: u.id, role, passwordHash: u.passwordHash })}`;
  };
  const cookie = await mk('TIENDA', 'tienda');
  const portalCookie = await mk('CLIENTE', 'cliente');
  const furniture = await db.furniture.findFirst({ where: { active: true, pieces: { some: {} } }, orderBy: { order: 'asc' } });
  if (!furniture) throw new Error('Se necesita al menos un mueble en la base');

  const newQuotation = async (name = 'ZZ-E2E Vencimientos') => {
    const q = await json(await createQuotation(req('POST', '/api/quotations', cookie, { clientName: name, finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty: 2 }] })));
    return q.id as string;
  };
  const newOrder = async (name?: string) => {
    const id = await newQuotation(name);
    const o = await json(await orderRoute(req('POST', `/api/quotations/${id}/order`, cookie), P(id)));
    return { id, total: o.totalWithIva as number };
  };
  const addDue = async (id: string, body: Json, who: string | null = cookie) => {
    const res = await postDue(req('POST', `/api/quotations/${id}/dues`, who, body), P(id));
    return { status: res.status, json: await json(res) };
  };
  const duesOf = async (id: string) => (await json(await listDues(req('GET', `/api/quotations/${id}/dues`, cookie), P(id)))).dues as Json[];
  const pay = async (id: string, amount: number) => json(await postPayment(req('POST', `/api/quotations/${id}/payments`, cookie, { amount, method: 'EFECTIVO' }), P(id)));
  const overdue = async (who: string | null = cookie) => {
    const res = await overdueRoute(req('GET', '/api/payments/overdue', who));
    return { status: res.status, json: await json(res) };
  };

  try {
    /* ---------- 0. Cálculo puro: reparto y estados ---------- */
    const sched = dueSchedule(
      [
        { id: 'b', dueDate: '2026-02-10', amount: 100 },
        { id: 'a', dueDate: '2026-01-10', amount: 100 },
        { id: 'c', dueDate: '2026-03-10', amount: 100 },
      ],
      150,
      '2026-02-20'
    );
    check(sched.map((d) => d.id).join('') === 'abc', 'los vencimientos se ordenan del más antiguo al más nuevo');
    check(sched[0].status === 'CUBIERTO' && sched[1].status === 'VENCIDO' && sched[1].covered === 50 && sched[1].outstanding === 50, 'lo cobrado cubre el más antiguo y el siguiente queda vencido con 50 pendientes');
    check(sched[2].status === 'PENDIENTE' && sched[2].daysLate === 0, 'uno futuro sin cubrir queda pendiente, sin atraso');
    check(sched[1].daysLate === 10, 'los días de atraso se cuentan desde el día límite', String(sched[1].daysLate));
    const sameDay = dueSchedule([{ id: 'x', dueDate: '2026-02-20', amount: 100 }], 0, '2026-02-20');
    check(sameDay[0].status === 'PENDIENTE', 'un vencimiento que vence hoy todavía no está vencido');
    const partialFuture = dueSchedule([{ id: 'x', dueDate: '2026-03-01', amount: 100 }], 40, '2026-02-20');
    check(partialFuture[0].status === 'PARCIAL' && partialFuture[0].outstanding === 60, 'un futuro cubierto en parte queda parcial');
    const over = dueSchedule([{ id: 'x', dueDate: '2026-01-01', amount: 100 }], 500, '2026-02-20');
    check(over[0].status === 'CUBIERTO' && over[0].covered === 100, 'un sobrepago no cubre de más');
    check(dueSchedule([{ id: 'x', dueDate: '2026-01-01', amount: 100 }], -30, '2026-02-20')[0].covered === 0, 'un cobrado negativo no cubre nada');

    /* ---------- 0b. Escrituras en fila y reintento de choques pasajeros ---------- */
    const order: number[] = [];
    await Promise.all([30, 5, 15].map((ms, i) => serialized('k', async () => { await new Promise((r) => setTimeout(r, ms)); order.push(i); })));
    check(order.join('') === '012', 'las escrituras con la misma clave se ejecutan en fila, en el orden en que llegan', order.join(''));
    const par: string[] = [];
    await Promise.all(['a', 'b'].map((k) => serialized(k, async () => { par.push(`${k}-in`); await new Promise((r) => setTimeout(r, 10)); par.push(`${k}-out`); })));
    check(par[0] === 'a-in' && par[1] === 'b-in', 'claves distintas no se esperan entre sí');
    let tries = 0;
    const retried = await retryTransient(async () => { if (++tries < 3) throw Object.assign(new Error('x'), { code: 'P2034' }); return 'ok'; });
    check(retried === 'ok' && tries === 3, 'un choque pasajero (P2034) se reintenta hasta que pasa');
    let nonTransientTries = 0;
    await retryTransient(async () => { nonTransientTries++; throw new Error('Unique constraint'); }).catch(() => undefined);
    check(nonTransientTries === 1, 'un error que no es pasajero no se reintenta');
    check(isTransientDbError(new Error('database is locked')) && !isTransientDbError(new Error('otra cosa')), 'reconoce la base ocupada y nada más');

    /* ---------- 1. Solo un pedido; permisos y validaciones ---------- */
    const draft = await newQuotation();
    check((await addDue(draft, { dueDate: addDays(today, 5), amount: 100 })).status === 400, 'una cotización que no es pedido no admite vencimientos (400)');
    const { id, total } = await newOrder();
    check(total > 0, 'se crea un pedido de prueba', `$${total}`);
    check((await addDue(id, { dueDate: addDays(today, 5), amount: 100 }, null)).status === 401, 'sin sesión no se agregan vencimientos (401)');
    check((await addDue(id, { dueDate: addDays(today, 5), amount: 100 }, portalCookie)).status === 403, 'el portal no agrega vencimientos (403)');
    const bad: [string, Json][] = [
      ['importe cero', { dueDate: addDays(today, 5), amount: 0 }],
      ['importe negativo', { dueDate: addDays(today, 5), amount: -10 }],
      ['importe como texto', { dueDate: addDays(today, 5), amount: '100' }],
      ['más de dos decimales', { dueDate: addDays(today, 5), amount: 10.555 }],
      ['fecha ausente', { amount: 100 }],
      ['fecha con formato libre', { dueDate: 'mañana', amount: 100 }],
      ['fecha imposible', { dueDate: '2026-02-30', amount: 100 }],
      ['nota larguísima', { dueDate: addDays(today, 5), amount: 100, note: 'x'.repeat(400) }],
    ];
    for (const [name, b] of bad) check((await addDue(id, b)).status === 400, `se rechaza: ${name} (400)`);
    check((await db.paymentDue.count({ where: { quotationId: id } })) === 0, 'ninguna entrada inválida deja un vencimiento');

    /* ---------- 2. Calendario: tres parcialidades, una vencida y dos futuras ---------- */
    const third = round(total / 3);
    // Importes exactos al centavo (la mitad y el cuarto de un tercio no siempre caen en centavos)
    const half = round(third / 2);
    const rest = round(third - half);
    const extra = round(third / 4);
    const v1 = await addDue(id, { dueDate: addDays(today, -10), amount: third, note: 'Anticipo acordado' });
    const v2 = await addDue(id, { dueDate: addDays(today, 15), amount: third });
    const v3 = await addDue(id, { dueDate: addDays(today, 30), amount: round(total - 2 * third) });
    check(v1.status === 201 && v2.status === 201 && v3.status === 201, 'se agregan tres vencimientos (201)');
    check(v3.json.dues.length === 3 && v3.json.dues[2].dueDate === addDays(today, 30), 'la respuesta trae el calendario ordenado por fecha');
    check(v1.json.due.dueDate.slice(0, 10) === addDays(today, -10) && v1.json.due.dueDate.endsWith('T12:00:00.000Z'), 'la fecha se guarda a mediodía UTC (sin cambio de día por zona horaria)');
    let list = await duesOf(id);
    check(list[0].status === 'VENCIDO' && list[0].daysLate === 10 && list[1].status === 'PENDIENTE' && list[2].status === 'PENDIENTE', 'sin cobros: el pasado está vencido (10 días) y los futuros pendientes');
    check(list[0].note === 'Anticipo acordado', 'la nota del vencimiento se conserva');

    /* ---------- 3. Los cobros cubren del más antiguo al más nuevo ---------- */
    await pay(id, half);
    list = await duesOf(id);
    check(list[0].status === 'VENCIDO' && list[0].covered === half, 'un cobro parcial cubre la mitad del vencido (sigue vencido)', `${list[0].covered}`);
    const p2 = await pay(id, rest);
    list = await duesOf(id);
    check(list[0].status === 'CUBIERTO' && list[0].outstanding === 0 && list[0].daysLate === 0, 'al completar el primero queda cubierto, sin atraso');
    check(list[1].status === 'PENDIENTE', 'el siguiente sigue pendiente');
    const p3 = await pay(id, extra);
    list = await duesOf(id);
    check(list[1].status === 'PARCIAL', 'un cobro extra deja el segundo vencimiento parcial (aún no vence)');

    /* ---------- 4. Una reversa devuelve el vencimiento a vencido ---------- */
    const rev = await reverseRoute(req('POST', `/api/quotations/${id}/payments/${p2.payment.id}/reverse`, cookie, { reason: 'Cheque rebotado' }), PP(id, p2.payment.id));
    check(rev.status === 201, 'se revierte el cobro');
    list = await duesOf(id);
    check(list[0].status === 'VENCIDO' && list[0].covered < list[0].amount, 'tras la reversa el primero vuelve a quedar vencido');
    check(round(list[0].covered + list[1].covered) === round(half + extra), 'lo cobrado neto se reparte de nuevo (reversa y cobro extra)', `${list[0].covered}+${list[1].covered}`);
    void p3;

    /* ---------- 5. La suma programada no puede pasar del total ---------- */
    check((await addDue(id, { dueDate: addDays(today, 40), amount: 1 })).status === 400, 'no se puede programar más que el total del pedido (400)');
    check((await db.paymentDue.count({ where: { quotationId: id } })) === 3, 'el intento rechazado no deja vencimiento');

    /* ---------- 5b. Altas simultáneas no rebasan el total ---------- */
    const racing = await newOrder();
    const slice = Math.floor((racing.total * 100) / 2) / 100; // media cuenta sin pasarse por un centavo
    const raceDues = await Promise.all([1, 2, 3].map(() => addDue(racing.id, { dueDate: addDays(today, 20), amount: slice })));
    check(raceDues.filter((r) => r.status === 201).length === 2 && raceDues.filter((r) => r.status === 400).length === 1, 'tres altas simultáneas de media cuenta: caben dos, la tercera rebasa el total', raceDues.map((r) => r.status).join(','));
    check(round((await duesOf(racing.id)).reduce((s, d) => s + d.amount, 0)) <= round(racing.total), 'tras la carrera la suma programada no pasa del total');

    /* ---------- 6. Editar y quitar ---------- */
    const dueId = list[2].id;
    const upd = await putDue(req('PUT', `/api/quotations/${id}/dues/${dueId}`, cookie, { dueDate: addDays(today, 45), amount: round(total - 2 * third), note: 'Contra entrega' }), PD(id, dueId));
    check(upd.status === 200, 'se edita un vencimiento (200)');
    list = await duesOf(id);
    check(list[2].dueDate === addDays(today, 45) && list[2].note === 'Contra entrega', 'la edición cambia fecha y nota');
    const tooBig = await putDue(req('PUT', `/api/quotations/${id}/dues/${dueId}`, cookie, { dueDate: addDays(today, 45), amount: total }), PD(id, dueId));
    check(tooBig.status === 400, 'editar a un importe que rebasa el total se rechaza (400)');
    check((await putDue(req('PUT', `/api/quotations/${id}/dues/inexistente`, cookie, { dueDate: addDays(today, 45), amount: 10 }), PD(id, 'inexistente'))).status === 404, 'editar un vencimiento inexistente da 404');
    const other = await newOrder();
    const foreign = await addDue(other.id, { dueDate: addDays(today, 5), amount: 50 });
    const crossed = await putDue(req('PUT', `/api/quotations/${id}/dues/${foreign.json.due.id}`, cookie, { dueDate: addDays(today, 5), amount: 10 }), PD(id, foreign.json.due.id));
    check(crossed.status === 404, 'un vencimiento de otro pedido no se edita desde este (404)');
    check((await deleteDue(req('DELETE', `/api/quotations/${id}/dues/${foreign.json.due.id}`, cookie), PD(id, foreign.json.due.id))).status === 404, 'ni se quita desde este (404)');
    const del = await deleteDue(req('DELETE', `/api/quotations/${id}/dues/${dueId}`, cookie), PD(id, dueId));
    check(del.status === 200 && (await json(del)).dues.length === 2, 'se quita un vencimiento');
    check((await deleteDue(req('DELETE', `/api/quotations/${id}/dues/${dueId}`, cookie), PD(id, dueId))).status === 404, 'quitarlo otra vez da 404');

    /* ---------- 7. Lista de vencidos ---------- */
    let od = await overdue();
    const mine = od.json.orders.find((o: Json) => o.quotationId === id);
    check(od.status === 200 && !!mine, 'el pedido con un vencimiento sin cubrir aparece en la lista de vencidos');
    check(mine && mine.daysLate === 10 && mine.dues.length === 1, 'la lista trae su atraso y su vencimiento vencido', mine ? `${mine.daysLate} días` : '');
    check(mine && mine.overdueAmount === round(third - (half + extra)), 'el importe vencido es lo que falta del vencimiento', mine ? String(mine.overdueAmount) : '');
    check(od.json.orders.every((o: Json) => o.overdueAmount > 0), 'solo aparecen pedidos con importe vencido');
    check(round(od.json.orders.reduce((s: number, o: Json) => s + o.overdueAmount, 0)) === od.json.totalOverdue, 'el total vencido suma los pedidos');
    check(!od.json.orders.some((o: Json) => o.quotationId === other.id), 'un vencimiento futuro no aparece como vencido');
    check((await overdue(null)).status === 401 && (await overdue(portalCookie)).status === 403, 'la lista de vencidos exige sesión interna (401/403)');
    await pay(id, round(third)); // cubre lo que faltaba del primero
    od = await overdue();
    check(!od.json.orders.some((o: Json) => o.quotationId === id), 'al cubrir el vencimiento el pedido sale de la lista de vencidos');

    /* ---------- 8. Cancelación ---------- */
    const late = await newOrder();
    await addDue(late.id, { dueDate: addDays(today, -3), amount: 100 });
    check((await overdue()).json.orders.some((o: Json) => o.quotationId === late.id), 'un pedido con vencimiento pasado aparece');
    const cancel = await PATCH(req('PATCH', `/api/quotations/${late.id}`, cookie, { status: 'CANCELADA' }), P(late.id));
    check(cancel.status === 200, 'el pedido se cancela');
    check(!(await overdue()).json.orders.some((o: Json) => o.quotationId === late.id), 'un pedido cancelado sale de la lista de vencidos');
    check((await addDue(late.id, { dueDate: addDays(today, 5), amount: 10 })).status === 400, 'un pedido cancelado no admite vencimientos nuevos (400)');
    const lateDue = (await duesOf(late.id))[0];
    check((await putDue(req('PUT', `/api/quotations/${late.id}/dues/${lateDue.id}`, cookie, { dueDate: addDays(today, 5), amount: 10 }), PD(late.id, lateDue.id))).status === 400, 'ni se editan los de un pedido cancelado (400)');

    /* ---------- 9. Tope por pedido ---------- */
    const many = await newOrder();
    let last = 201;
    for (let i = 0; i < 24; i++) last = (await addDue(many.id, { dueDate: addDays(today, 10 + i), amount: 1 })).status;
    check(last === 201 && (await duesOf(many.id)).length === 24, 'se pueden programar hasta 24 vencimientos');
    check((await addDue(many.id, { dueDate: addDays(today, 99), amount: 1 })).status === 400, 'el vencimiento 25 se rechaza (400)');
  } finally {
    await db.paymentDue.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.payment.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } }, kind: 'REVERSA' } });
    await db.payment.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.quotation.deleteMany({ where: { clientName: { startsWith: 'ZZ-E2E' } } });
    await db.user.deleteMany({ where: { email: { startsWith: 'zz-e2e-ven-' } } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }
  console.log(failures ? `\n${failures} FALLO(S), ${passed} OK` : `\nE2E VENCIMIENTOS COMPLETO — ${passed} verificaciones OK`);
  if (failures) process.exitCode = 1;
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
