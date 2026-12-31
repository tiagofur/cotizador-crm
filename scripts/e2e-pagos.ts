/* E2E: cobros por pedido. Anticipo + abonos, sobrepago como saldo a favor, reintentos sin
   duplicar, carreras, reversas enlazadas y pedido con cobros que no se borra.
   Datos temporales ZZ-E2E que se borran. Ejecutar contra una COPIA:
     DATABASE_URL=file:/tmp/copia.db bun scripts/e2e-pagos.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PUT, PATCH, DELETE } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { GET as listPaymentsRoute, POST as postPayment } from '@/app/api/quotations/[id]/payments/route';
import { POST as reverseRoute } from '@/app/api/quotations/[id]/payments/[paymentId]/reverse/route';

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

async function main() {
  const stamp = String(Date.now()).slice(-7);
  const user = await db.user.create({
    data: { name: 'ZZ-E2E Cobranza', email: `zz-e2e-pag-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role: 'TIENDA' },
  });
  const cookie = `nahu_session=${await createSession({ id: user.id, role: 'TIENDA', passwordHash: user.passwordHash })}`;
  const furniture = await db.furniture.findFirst({ where: { active: true, pieces: { some: {} } }, orderBy: { order: 'asc' } });
  if (!furniture) throw new Error('Se necesita al menos un mueble en la base');
  const base = { clientName: 'ZZ-E2E Pagos', finish: 'BLANCO', applyDistributor: false };
  const ids: string[] = [];

  const newQuotation = async (qty = 2) => {
    const q = await json(await createQuotation(req('POST', '/api/quotations', cookie, { ...base, items: [{ furnitureId: furniture.id, qty }] })));
    ids.push(q.id);
    return q;
  };
  const newOrder = async (qty = 2) => {
    const q = await newQuotation(qty);
    const o = await json(await orderRoute(req('POST', `/api/quotations/${q.id}/order`, cookie), P(q.id)));
    return { id: q.id as string, total: o.totalWithIva as number };
  };
  const pay = async (id: string, body: unknown, who: string | null = cookie) => {
    const res = await postPayment(req('POST', `/api/quotations/${id}/payments`, who, body), P(id));
    return { status: res.status, json: await json(res) };
  };
  const reverse = async (id: string, paymentId: string, body: unknown) => {
    const res = await reverseRoute(req('POST', `/api/quotations/${id}/payments/${paymentId}/reverse`, cookie, body), PP(id, paymentId));
    return { status: res.status, json: await json(res) };
  };
  const summaryOf = async (id: string) => (await json(await listPaymentsRoute(req('GET', `/api/quotations/${id}/payments`, cookie), P(id)))).summary as Json;

  try {
    /* ---------- 1. Solo un pedido recibe cobros; validaciones ---------- */
    const draft = await newQuotation();
    check((await pay(draft.id, { amount: 100, method: 'EFECTIVO' })).status === 400, 'una cotización que no es pedido no recibe cobros (400)');

    const order = await newOrder();
    const { id, total } = order;
    check(total > 0, 'se crea un pedido de prueba', `$${total}`);
    check((await pay(id, { amount: 100, method: 'EFECTIVO' }, null)).status === 401, 'sin sesión no se registran cobros (401)');
    const bad: [string, unknown][] = [
      ['importe cero', { amount: 0, method: 'EFECTIVO' }],
      ['importe negativo', { amount: -50, method: 'EFECTIVO' }],
      ['importe como texto', { amount: '100', method: 'EFECTIVO' }],
      ['más de dos decimales', { amount: 10.555, method: 'EFECTIVO' }],
      ['importe enorme', { amount: 99_000_000, method: 'EFECTIVO' }],
      ['medio inventado', { amount: 100, method: 'BITCOIN' }],
      ['fecha futura', { amount: 100, method: 'EFECTIVO', paidAt: '2099-01-01' }],
      ['fecha inválida', { amount: 100, method: 'EFECTIVO', paidAt: 'ayer' }],
      ['referencia larguísima', { amount: 100, method: 'TRANSFERENCIA', reference: 'x'.repeat(200) }],
    ];
    for (const [name, b] of bad) check((await pay(id, b)).status === 400, `se rechaza: ${name} (400)`);
    check((await db.payment.count({ where: { quotationId: id } })) === 0, 'ninguna entrada inválida deja un cobro');

    /* ---------- 2. Anticipo + abonos: el saldo cuadra, el total no cambia ---------- */
    const anticipo = Math.round(total * 0.3 * 100) / 100;
    const a1 = await pay(id, { amount: anticipo, method: 'TRANSFERENCIA', reference: 'SPEI-001', paidAt: '2026-12-01' });
    check(a1.status === 201 && a1.json.payment.kind === 'COBRO', 'el anticipo se registra (201)');
    check(a1.json.payment.paidAt === '2026-12-01T12:00:00.000Z', 'una fecha sin hora se guarda a mediodía UTC (no cambia de día por zona horaria)', a1.json.payment.paidAt);
    check((await pay(id, { amount: 10, method: 'EFECTIVO', paidAt: '2026-02-30' })).status === 400, 'una fecha imposible (30 de febrero) se rechaza (400)');
    check(a1.json.summary.status === 'PARCIAL' && a1.json.summary.collected === anticipo, 'tras el anticipo el cobro es parcial', `cobrado ${a1.json.summary.collected}`);
    check(Math.abs(a1.json.summary.pending - (total - anticipo)) < 0.005, 'el saldo pendiente es total − anticipo', `${a1.json.summary.pending}`);
    const abono1 = Math.round(total * 0.3 * 100) / 100;
    const a2 = await pay(id, { amount: abono1, method: 'TARJETA' });
    const resto = Math.round((total - anticipo - abono1) * 100) / 100;
    const a3 = await pay(id, { amount: resto, method: 'EFECTIVO', note: 'liquidación' });
    check(a3.json.summary.status === 'PAGADO' && a3.json.summary.pending === 0 && a3.json.summary.creditBalance === 0, 'con anticipo + dos abonos el pedido queda pagado', `cobrado ${a3.json.summary.collected} de ${total}`);
    const afterPay = await db.quotation.findUniqueOrThrow({ where: { id } });
    check(afterPay.totalWithIva === total, 'registrar cobros no cambia el total vendido');

    /* ---------- 3. Sobrepago: saldo a favor visible, no oculto ---------- */
    const over = await pay(id, { amount: 100, method: 'EFECTIVO' });
    check(over.json.summary.status === 'SALDO_A_FAVOR' && over.json.summary.creditBalance === 100 && over.json.summary.pending === 0, 'un sobrepago queda como saldo a favor de $100', JSON.stringify({ c: over.json.summary.creditBalance }));

    /* ---------- 4. Reintentos e idempotencia ---------- */
    const key = `zz-e2e-${stamp}-a`;
    const r1 = await pay(id, { amount: 50, method: 'EFECTIVO', idempotencyKey: key });
    const r2 = await pay(id, { amount: 50, method: 'EFECTIVO', idempotencyKey: key });
    check(r1.status === 201 && r2.status === 200 && r2.json.replay === true && r1.json.payment.id === r2.json.payment.id, 'reintentar con la misma clave devuelve el mismo cobro');
    check((await db.payment.count({ where: { idempotencyKey: key } })) === 1, 'el reintento no duplica el cobro');
    const other = await newOrder(1);
    check((await pay(other.id, { amount: 50, method: 'EFECTIVO', idempotencyKey: key })).status === 409, 'la misma clave en otro pedido se rechaza (409)');
    const raceKey = `zz-e2e-${stamp}-race`;
    const race = await Promise.all([
      pay(id, { amount: 25, method: 'EFECTIVO', idempotencyKey: raceKey }),
      pay(id, { amount: 25, method: 'EFECTIVO', idempotencyKey: raceKey }),
      pay(id, { amount: 25, method: 'EFECTIVO', idempotencyKey: raceKey }),
    ]);
    check(race.every((r) => r.status === 200 || r.status === 201), 'tres envíos simultáneos con la misma clave responden bien', race.map((r) => r.status).join(','));
    check((await db.payment.count({ where: { idempotencyKey: raceKey } })) === 1, 'tres envíos simultáneos dejan un solo cobro');

    /* ---------- 5. Reversas ---------- */
    const before = await summaryOf(id);
    check((await reverse(id, over.json.payment.id, {})).status === 400, 'la reversa exige motivo (400)');
    check((await reverse(id, over.json.payment.id, { reason: '   ' })).status === 400, 'un motivo solo con espacios no vale (400)');
    const rev = await reverse(id, over.json.payment.id, { reason: 'Se cobró de más por error' });
    check(rev.status === 201 && rev.json.payment.kind === 'REVERSA' && rev.json.payment.reversesId === over.json.payment.id, 'la reversa queda enlazada al cobro original (201)');
    check(rev.json.summary.collected === round(before.collected - 100) && rev.json.summary.creditBalance === round(before.creditBalance - 100), 'la reversa resta el importe del saldo', `cobrado ${rev.json.summary.collected}`);
    const originalStill = await db.payment.findUnique({ where: { id: over.json.payment.id } });
    check(originalStill?.amount === 100 && originalStill.kind === 'COBRO', 'el cobro original sigue ahí, sin editarse ni borrarse');
    check((await reverse(id, over.json.payment.id, { reason: 'otra vez' })).status === 409, 'un cobro no se revierte dos veces (409)');
    check((await reverse(id, rev.json.payment.id, { reason: 'revertir la reversa' })).status === 400, 'una reversa no se puede revertir (400)');
    check((await reverse(id, a1.json.payment.id.replace(/.$/, 'x'), { reason: 'no existe' })).status === 404, 'revertir un cobro inexistente da 404');
    check((await reverse(other.id, a2.json.payment.id, { reason: 'de otro pedido' })).status === 404, 'no se revierte un cobro de otro pedido (404)');
    const listed = await json(await listPaymentsRoute(req('GET', `/api/quotations/${id}/payments`, cookie), P(id)));
    check(listed.payments.find((p: Json) => p.id === over.json.payment.id)?.reversed === true, 'la lista marca el cobro como revertido');

    const raceRev = await Promise.all([
      reverse(id, a2.json.payment.id, { reason: 'carrera 1' }),
      reverse(id, a2.json.payment.id, { reason: 'carrera 2' }),
      reverse(id, a2.json.payment.id, { reason: 'carrera 3' }),
    ]);
    const okCount = raceRev.filter((r) => r.status === 201).length;
    check(okCount === 1 && raceRev.filter((r) => r.status === 409).length === 2, 'tres reversas simultáneas del mismo cobro: solo una procede', raceRev.map((r) => r.status).join(','));
    check((await db.payment.count({ where: { reversesId: a2.json.payment.id } })) === 1, 'queda una sola reversa en la base');

    /* ---------- 6. Pedido cambia de total (revisión): los cobros se conservan ---------- */
    const cobradoAntes = (await summaryOf(id)).collected as number;
    const edited = await PUT(req('PUT', `/api/quotations/${id}`, cookie, { ...base, items: [{ furnitureId: furniture.id, qty: 3 }] }), P(id));
    const editedJson = await json(edited);
    check(edited.status === 200 && editedJson.totalWithIva > total, 'agregar un mueble sube el total del pedido', `${total} → ${editedJson.totalWithIva}`);
    const sAfterEdit = await summaryOf(id);
    check(sAfterEdit.collected === cobradoAntes && sAfterEdit.total === editedJson.totalWithIva, 'los cobros se conservan y el saldo se recalcula con el total nuevo');

    /* ---------- 7. Cancelado y borrado ---------- */
    const del = await DELETE(req('DELETE', `/api/quotations/${id}`, cookie), P(id));
    // TIENDA no borra documentos (403): se prueba el bloqueo con un admin
    const admin = await db.user.create({ data: { name: 'ZZ-E2E Admin', email: `zz-e2e-pagadm-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role: 'ADMIN' } });
    const adminCookie = `nahu_session=${await createSession({ id: admin.id, role: 'ADMIN', passwordHash: admin.passwordHash })}`;
    try {
      const delAdmin = await DELETE(req('DELETE', `/api/quotations/${id}`, adminCookie), P(id));
      check(del.status === 403 && delAdmin.status === 409, 'un pedido con cobros no se borra (409); se cancela', `${del.status}/${delAdmin.status}`);
    } finally {
      await db.user.delete({ where: { id: admin.id } });
    }
    const cancel = await PATCH(req('PATCH', `/api/quotations/${id}`, cookie, { status: 'CANCELADA' }), P(id));
    check(cancel.status === 200, 'el pedido se cancela (200)');
    check((await pay(id, { amount: 10, method: 'EFECTIVO' })).status === 400, 'un pedido cancelado no recibe cobros nuevos (400)');
    const lastCobro = listed.payments.find((p: Json) => p.kind === 'COBRO' && !p.reversed && p.id !== over.json.payment.id);
    const revCancelled = await reverse(id, lastCobro.id, { reason: 'Pedido cancelado: se devuelve' });
    check(revCancelled.status === 201, 'en un pedido cancelado sí se pueden revertir cobros (devolución)');
  } finally {
    await db.payment.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } }, kind: 'REVERSA' } });
    await db.payment.deleteMany({ where: { quotation: { clientName: { startsWith: 'ZZ-E2E' } } } });
    await db.quotation.deleteMany({ where: { clientName: { startsWith: 'ZZ-E2E' } } });
    await db.user.deleteMany({ where: { email: { startsWith: 'zz-e2e-pag-' } } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }
  console.log(failures ? `\n${failures} FALLO(S), ${passed} OK` : `\nE2E PAGOS COMPLETO — ${passed} verificaciones OK`);
  if (failures) process.exitCode = 1;
}

function round(n: number) { return Math.round(n * 100) / 100; }

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
