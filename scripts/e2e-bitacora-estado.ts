/* E2E: la bitácora de estado registra cada cambio real (quién, de→a, cuándo), no los intentos
   rechazados ni los guardados sin cambio de estado. Datos temporales ZZ-E2E que se borran.
     DATABASE_URL=file:/tmp/copia.db bun scripts/e2e-bitacora-estado.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PATCH, GET } from '@/app/api/quotations/[id]/route';
const patchQuotation = PATCH;
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una COPIA (DATABASE_URL=file:/ruta/copia.db)');
  process.exit(2);
}

let failures = 0;
let passed = 0;
function check(cond: boolean, msg: string, extra = '') {
  if (cond) { passed++; console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`); }
  else { failures++; console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`); }
}
const P = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, path: string, cookie: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function main() {
  const stamp = String(Date.now()).slice(-7);
  const user = await db.user.create({
    data: { name: 'ZZ-E2E Vendedora', email: `zz-e2e-bit-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role: 'TIENDA' },
  });
  const cookie = `nahu_session=${await createSession({ id: user.id, role: 'TIENDA', passwordHash: user.passwordHash })}`;
  const furniture = await db.furniture.findFirst({ where: { pieces: { some: {} } } });
  if (!furniture) throw new Error('Se necesita al menos un mueble en la copia');
  let quotationId: string | null = null;
  const crmClient = await db.client.create({ data: { name: `ZZ-E2E CRM ${stamp}`, stage: 'NUEVO' } });
  try {
    // Historial del CRM: un borrador se guarda, no se envía, y no mueve la etapa del cliente
    const draftRes = await createQuotation(req('POST', '/api/quotations', cookie, {
      clientId: crmClient.id, clientName: crmClient.name, finish: 'BLANCO', applyDistributor: false,
      items: [{ furnitureId: furniture.id, qty: 1 }],
    }));
    check(draftRes.status === 201, 'crear un borrador para un cliente del CRM responde 201');
    const draftQuote = await draftRes.json();
    const draftInter = await db.interaction.findFirst({ where: { clientId: crmClient.id } });
    check(!!draftInter && draftInter.subject === `Borrador ${draftQuote.folio}` && draftInter.content.includes('aún no se envía'), 'el historial dice borrador, no "Se envió"', draftInter?.subject ?? '');
    const afterDraft = await db.client.findUniqueOrThrow({ where: { id: crmClient.id } });
    check(afterDraft.stage === 'NUEVO', 'un borrador no mueve al cliente a COTIZADO', afterDraft.stage);
    // Solo el cambio a Enviada registra el envío en el CRM y mueve al cliente a COTIZADO
    const sentRes = await patchQuotation(req('PATCH', `/api/quotations/${draftQuote.id}`, cookie, { status: 'ENVIADA' }), P(draftQuote.id));
    check(sentRes.status === 200, 'enviar el borrador (→ Enviada) responde 200', String(sentRes.status));
    const sentInter = await db.interaction.findFirst({ where: { clientId: crmClient.id, subject: `Cotización ${draftQuote.folio}` } });
    check(sentInter?.content.startsWith('Se envió la cotización') === true, 'al enviar sí queda "Se envió" en el historial del CRM');
    const afterSent = await db.client.findUniqueOrThrow({ where: { id: crmClient.id } });
    check(afterSent.stage === 'COTIZADO', 'al enviar, el cliente pasa a COTIZADO', afterSent.stage);
    await db.quotation.delete({ where: { id: draftQuote.id } });
    await db.interaction.deleteMany({ where: { clientId: crmClient.id } });

    const created = await (await createQuotation(req('POST', '/api/quotations', cookie, {
      clientName: 'ZZ-E2E Bitácora', finish: 'BLANCO', applyDistributor: false,
      items: [{ furnitureId: furniture.id, qty: 1 }],
    }))).json();
    quotationId = created.id as string;
    const id = quotationId;

    const patch = (body: unknown) => PATCH(req('PATCH', `/api/quotations/${id}`, cookie, body), P(id));
    const logs = () => db.quotationStatusLog.findMany({ where: { quotationId: id }, orderBy: { createdAt: 'asc' } });

    const r1 = await patch({ status: 'ENVIADA' });
    check(r1.status === 200, 'cambiar BORRADOR → ENVIADA responde 200');
    let l = await logs();
    check(l.length === 1 && l[0].fromStatus === 'BORRADOR' && l[0].toStatus === 'ENVIADA', 'queda un registro de BORRADOR → ENVIADA', `${l.length} registro(s)`);
    check(l[0]?.byName === 'ZZ-E2E Vendedora' && l[0]?.userId === user.id, 'el registro dice quién lo cambió');

    await patch({ status: 'ENVIADA', notes: 'solo nota' });
    check((await logs()).length === 1, 'guardar sin cambiar el estado no agrega registro');

    const bad = await patch({ status: 'ESTADO_INVENTADO' });
    check(bad.status === 400, 'un estado inválido se rechaza (400)');
    check((await logs()).length === 1, 'un cambio rechazado no deja registro');

    const order = await orderRoute(req('POST', `/api/quotations/${id}/order`, cookie), P(id));
    check(order.status === 200, 'convertir en pedido responde 200', String(order.status));
    l = await logs();
    check(l.length === 2 && l[1].fromStatus === 'ENVIADA' && l[1].toStatus === 'PRODUCCION', 'convertir en pedido registra ENVIADA → PRODUCCION');

    const detail = await (await GET(req('GET', `/api/quotations/${id}`, cookie), P(id))).json();
    check(Array.isArray(detail.statusLogs) && detail.statusLogs.length === 2 && detail.statusLogs[0].toStatus === 'PRODUCCION', 'el detalle trae la bitácora, más reciente primero');

    await patch({ status: 'TERMINADO' });
    await patch({ status: 'ENTREGADA' });
    const noReason = await patch({ status: 'PRODUCCION' });
    check(noReason.status === 400, 'devolver una entrega a producción sin motivo se rechaza (400)');
    const blankReason = await patch({ status: 'PRODUCCION', reason: '   ' });
    check(blankReason.status === 400, 'un motivo solo con espacios cuenta como vacío (400)');
    check((await logs()).length === 4, 'los intentos sin motivo no dejan registro');

    const withReason = await patch({ status: 'PRODUCCION', reason: 'Falta una puerta, se reabre el taller' });
    check(withReason.status === 200, 'devolver a producción con motivo responde 200');
    l = await logs();
    check(l.length === 5 && l[4].fromStatus === 'ENTREGADA' && l[4].toStatus === 'PRODUCCION' && l[4].reason === 'Falta una puerta, se reabre el taller', 'el registro guarda el motivo');

    await patch({ status: 'CANCELADA', reason: undefined });
    const reopen = await patch({ status: 'ENVIADA' });
    check(reopen.status === 400, 'un documento cancelado no se reabre (400)');
    check((await logs()).length === 6, 'cancelar sí queda registrado; reabrir no');
  } finally {
    if (quotationId) await db.quotation.deleteMany({ where: { id: quotationId } });
    await db.interaction.deleteMany({ where: { clientId: crmClient.id } });
    await db.client.delete({ where: { id: crmClient.id } });
    await db.user.delete({ where: { id: user.id } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }
  console.log(failures ? `\n${failures} FALLO(S), ${passed} OK` : `\nE2E BITÁCORA DE ESTADO COMPLETO — ${passed} verificaciones OK`);
  if (failures) process.exitCode = 1;
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
