/* E2E: reporte de cobros por periodo y cliente (JSON y Excel). Fechas reales de cada movimiento,
   reversas que restan en su propia fecha, filtros y validaciones.
   Datos temporales ZZ-E2E que se borran. Ejecutar contra una COPIA:
     DATABASE_URL=file:/tmp/copia.db bun scripts/e2e-reporte-cobros.ts */
import { NextRequest } from 'next/server';
import * as XLSX from 'xlsx';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { POST as postPayment } from '@/app/api/quotations/[id]/payments/route';
import { POST as reverseRoute } from '@/app/api/quotations/[id]/payments/[paymentId]/reverse/route';
import { GET as reportRoute } from '@/app/api/payments/report/route';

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
const PP = (id: string, paymentId: string) => ({ params: Promise.resolve({ id, paymentId }) });
const req = (method: string, path: string, cookie: string | null, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const json = async (res: Response): Promise<Json> => ((await res.json().catch(() => null)) ?? {}) as Json;
const round = (n: number) => Math.round(n * 100) / 100;

async function main() {
  const stamp = String(Date.now()).slice(-7);
  const mk = async (role: 'TIENDA' | 'CLIENTE', tag: string) => {
    const u = await db.user.create({
      data: { name: `ZZ-E2E ${tag}`, email: `zz-e2e-rep-${tag}-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role },
    });
    return `nahu_session=${await createSession({ id: u.id, role, passwordHash: u.passwordHash })}`;
  };
  const cookie = await mk('TIENDA', 'tienda');
  const portalCookie = await mk('CLIENTE', 'cliente');
  const furniture = await db.furniture.findFirst({ where: { active: true, pieces: { some: {} } }, orderBy: { order: 'asc' } });
  if (!furniture) throw new Error('Se necesita al menos un mueble en la base');
  const clientA = await db.client.create({ data: { name: 'ZZ-E2E Cliente A' } });
  const clientB = await db.client.create({ data: { name: 'ZZ-E2E Cliente B' } });

  const newOrder = async (client: { id: string; name: string }) => {
    const q = await json(await createQuotation(req('POST', '/api/quotations', cookie, { clientName: client.name, finish: 'BLANCO', applyDistributor: false, items: [{ furnitureId: furniture.id, qty: 2 }] })));
    await orderRoute(req('POST', `/api/quotations/${q.id}/order`, cookie), P(q.id));
    await db.quotation.update({ where: { id: q.id }, data: { clientId: client.id } });
    return q.id as string;
  };
  const pay = async (id: string, body: Json) => {
    const res = await postPayment(req('POST', `/api/quotations/${id}/payments`, cookie, body), P(id));
    return json(res);
  };
  const report = async (qs: string, who: string | null = cookie) => {
    const res = await reportRoute(req('GET', `/api/payments/report${qs}`, who));
    return { status: res.status, json: await json(res.clone()), res };
  };

  try {
    const orderA = await newOrder(clientA);
    const orderB = await newOrder(clientB);
    // Rango propio e histórico para que nada real de la base entre al reporte
    const a1 = await pay(orderA, { amount: 1000, method: 'TRANSFERENCIA', reference: 'R-A1', paidAt: '2026-03-10' });
    const a2 = await pay(orderA, { amount: 500, method: 'EFECTIVO', paidAt: '2026-03-20' });
    await pay(orderB, { amount: 300.5, method: 'TARJETA', paidAt: '2026-03-15' });
    await pay(orderB, { amount: 200, method: 'EFECTIVO', paidAt: '2026-04-02' });
    // Reversa del primer cobro de A, en abril: resta en abril, no en marzo
    const rev = await json(await reverseRoute(req('POST', `/api/quotations/${orderA}/payments/${a1.payment.id}/reverse`, cookie, { reason: 'Captura duplicada', paidAt: '2026-04-05' }), PP(orderA, a1.payment.id)));
    check(rev.payment?.paidAt === '2026-04-05T12:00:00.000Z', 'la reversa se guarda con la fecha indicada (mediodía UTC)', rev.payment?.paidAt);
    const futureRev = await reverseRoute(req('POST', `/api/quotations/${orderA}/payments/${a2.payment.id}/reverse`, cookie, { reason: 'x', paidAt: '2099-01-01' }), PP(orderA, a2.payment.id));
    check(futureRev.status === 400, 'una reversa con fecha futura se rechaza (400)');
    const badRev = await reverseRoute(req('POST', `/api/quotations/${orderA}/payments/${a2.payment.id}/reverse`, cookie, { reason: 'x', paidAt: '2026-02-30' }), PP(orderA, a2.payment.id));
    check(badRev.status === 400, 'una reversa con fecha imposible se rechaza (400)');

    /* ---------- Permisos y validaciones ---------- */
    check((await report('?from=2026-03-01&to=2026-04-30', null)).status === 401, 'sin sesión no hay reporte (401)');
    check((await report('?from=2026-03-01&to=2026-04-30', portalCookie)).status === 403, 'el portal no ve el reporte (403)');
    for (const [name, qs] of [
      ['fecha inicial inválida', '?from=ayer'],
      ['fecha final imposible', '?to=2026-02-30'],
      ['rango invertido', '?from=2026-05-01&to=2026-04-01'],
      ['formato desconocido', '?format=pdf'],
    ] as const) check((await report(qs)).status === 400, `se rechaza: ${name} (400)`);

    /* ---------- Totales: marzo y abril por separado ---------- */
    const mar = await report('?from=2026-03-01&to=2026-03-31');
    check(mar.status === 200 && mar.json.totals.collected === 1800.5 && mar.json.totals.reversed === 0 && mar.json.totals.net === 1800.5, 'marzo: cobrado 1,800.50 sin reversas', JSON.stringify(mar.json.totals));
    const apr = await report('?from=2026-04-01&to=2026-04-30');
    check(apr.json.totals.collected === 200 && apr.json.totals.reversed === 1000 && apr.json.totals.net === -800, 'abril: la reversa resta en abril (cobrado 200, revertido 1,000, neto −800)', JSON.stringify(apr.json.totals));
    const both = await report('?from=2026-03-01&to=2026-04-30');
    check(both.json.totals.net === round(1800.5 + 200 - 1000), 'el periodo completo suma bien (neto 1,000.50)', String(both.json.totals.net));
    check(both.json.totals.count === 5, 'cuenta 5 movimientos (4 cobros + 1 reversa)', String(both.json.totals.count));

    /* ---------- Por medio y por cliente ---------- */
    const byM = Object.fromEntries(both.json.byMethod.map((m: Json) => [m.method, m]));
    check(byM.TRANSFERENCIA.collected === 1000 && byM.TRANSFERENCIA.reversed === 1000 && byM.TRANSFERENCIA.net === 0, 'por medio: la transferencia queda en cero tras la reversa');
    check(byM.EFECTIVO.net === 700 && byM.TARJETA.net === 300.5, 'por medio: efectivo 700 y tarjeta 300.50');
    check(both.json.byMethod.reduce((s: number, m: Json) => s + m.net, 0) === both.json.totals.net, 'los medios suman el total');
    const byC = Object.fromEntries(both.json.byClient.map((c: Json) => [c.clientName, c]));
    check(byC['ZZ-E2E Cliente A'].net === 500, 'por cliente: A neto 500', String(byC['ZZ-E2E Cliente A']?.net));
    check(byC['ZZ-E2E Cliente B'].net === 500.5, 'por cliente: B neto 500.50', String(byC['ZZ-E2E Cliente B']?.net));
    check(both.json.byClient.reduce((s: number, c: Json) => s + c.net, 0) === both.json.totals.net, 'los clientes suman el total');

    /* ---------- Filtro por cliente y límites del día ---------- */
    const onlyB = await report(`?from=2026-03-01&to=2026-04-30&clientId=${clientB.id}`);
    check(onlyB.json.movements.length === 2 && onlyB.json.movements.every((m: Json) => m.clientId === clientB.id), 'el filtro por cliente solo trae sus movimientos');
    const edge = await report('?from=2026-03-15&to=2026-03-15');
    check(edge.json.totals.collected === 300.5 && edge.json.movements.length === 1, 'un solo día incluye ese día completo (inicio y fin inclusivos)');
    const none = await report('?from=2026-06-01&to=2026-06-30');
    check(none.json.totals.count === 0 && none.json.movements.length === 0 && none.json.byClient.length === 0, 'un periodo sin cobros devuelve todo en cero');
    const ordered = both.json.movements.map((m: Json) => m.paidAt);
    check(ordered.every((d: string, i: number) => i === 0 || ordered[i - 1] <= d), 'los movimientos salen en orden cronológico');

    /* ---------- Excel ---------- */
    const x = await report('?from=2026-03-01&to=2026-04-30&format=xlsx');
    check(x.status === 200 && (x.res.headers.get('content-type') ?? '').includes('spreadsheetml'), 'el Excel se descarga (200, xlsx)');
    const wb = XLSX.read(Buffer.from(await x.res.arrayBuffer()), { type: 'buffer' });
    check(wb.SheetNames.join(',') === 'RESUMEN,MOVIMIENTOS', 'el Excel trae las hojas RESUMEN y MOVIMIENTOS', wb.SheetNames.join(','));
    const mov = XLSX.utils.sheet_to_json<Json>(wb.Sheets.MOVIMIENTOS, { header: 1 }) as unknown[][];
    check(mov.length === 1 + 5, 'MOVIMIENTOS: encabezado + 5 filas', String(mov.length));
    const sum = mov.slice(1).reduce((s, r) => s + (r[7] as number), 0);
    check(round(sum) === 1000.5, 'MOVIMIENTOS: las reversas van en negativo y la columna suma el neto (1,000.50)', String(round(sum)));
  } finally {
    await db.payment.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } }, kind: 'REVERSA' } });
    await db.payment.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.quotation.deleteMany({ where: { clientName: { startsWith: 'ZZ-E2E' } } });
    await db.client.deleteMany({ where: { name: { startsWith: 'ZZ-E2E' } } });
    await db.user.deleteMany({ where: { email: { startsWith: 'zz-e2e-rep-' } } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }
  console.log(failures ? `\n${failures} FALLO(S), ${passed} OK` : `\nE2E REPORTE DE COBROS COMPLETO — ${passed} verificaciones OK`);
  if (failures) process.exitCode = 1;
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
