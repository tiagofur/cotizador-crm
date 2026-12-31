/* E2E de validación y redondeo de cotizaciones internas (POST/PUT /api/quotations) y del PDF
   comercial. Usa datos temporales ZZ-E2E que borra al terminar.
   Ejecutar SIEMPRE contra una copia, con cwd = raíz del proyecto:
     DATABASE_URL=file:/tmp/copy.db bun scripts/e2e-cotizaciones-validacion.ts */
import { NextRequest } from 'next/server';
import { inflateSync } from 'node:zlib';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { round2 } from '@/lib/num';
import { computeQuoteTotals, type FurnitureLike } from '@/lib/pricing';
import { computeMaquilaTotals } from '@/lib/maquila-pricing';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PUT as putQuotation } from '@/app/api/quotations/[id]/route';
import { GET as getPdf } from '@/app/api/quotations/[id]/pdf/route';

if (/db\/custom\.db/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Esta suite escribe datos temporales: córrela contra una COPIA (DATABASE_URL=file:/ruta/copia.db)');
  process.exit(2);
}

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

const P = (id: string) => ({ params: Promise.resolve({ id }) });
const send = (method: 'POST' | 'PUT' | 'GET', path: string, cookie: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const body = async (res: Response): Promise<Json> => ((await res.json().catch(() => null)) ?? {}) as Json;
/** Texto visible de un PDF de PDFKit: descomprime cada stream y decodifica los textos <hex> */
function pdfText(buf: Buffer): string {
  const raw = buf.toString('latin1');
  let out = '';
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const content = inflateSync(buf.subarray(start, end)).toString('latin1');
      for (const h of content.matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(h[1], 'hex').toString('latin1');
      for (const t of content.matchAll(/\(((?:[^()\\]|\\.)*)\)\s*Tj/g)) out += t[1];
      out += '\n';
    } catch {
      /* stream no comprimido (imágenes, fuentes) */
    }
  }
  return out;
}
const isCents = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

async function main() {
  const stamp = String(Date.now()).slice(-7);
  const user = await db.user.create({
    data: { name: 'ZZ-E2E Tienda', email: `zz-e2e-val-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role: 'TIENDA' },
  });
  const cookie = `nahu_session=${await createSession({ id: user.id, role: 'TIENDA', passwordHash: user.passwordHash })}`;

  const board = await db.material.create({
    data: { name: `ZZ-E2E Tablero ${stamp}`, type: 'TABLERO', costPerM2: 333.333, sheetWidth: 1830, sheetLength: 2440, sheetCost: 1017.77, edgeBandCostMl: 6.333 },
  });
  const noPrice = await db.material.create({ data: { name: `ZZ-E2E Tablero sin precio ${stamp}`, type: 'TABLERO', costPerM2: 100 } });
  const counter = await db.material.create({ data: { name: `ZZ-E2E Cubierta ${stamp}`, type: 'CUBIERTA', costPerMl: 777.77 } });
  const furniture = await db.furniture.create({
    data: {
      code: `ZZ-E2E-${stamp}`, name: 'ZZ-E2E Gabinete', width: 600, height: 720, depth: 580,
      appliesCountertop: true, countertopWidthM: 0.6,
      pieces: { create: [{ name: 'Lateral', qty: 2, length: 720, width: 580, materialId: board.id, bandLong1: true }] },
    },
  });
  const retired = await db.furniture.create({
    data: { code: `ZZ-E2E-R${stamp}`, name: 'ZZ-E2E Retirado', active: false, pieces: { create: [{ name: 'P', qty: 1, length: 500, width: 300, materialId: board.id }] } },
  });

  const base = { clientName: 'ZZ-E2E Cliente', finish: 'BLANCO', applyDistributor: false };
  const post = async (b: unknown) => createQuotation(send('POST', '/api/quotations', cookie, b));

  try {
    /* ---------- Cocinas: entradas inválidas ---------- */
    const bad: [string, unknown][] = [
      ['cantidad negativa', { ...base, items: [{ furnitureId: furniture.id, qty: -3 }] }],
      ['cantidad 0', { ...base, items: [{ furnitureId: furniture.id, qty: 0 }] }],
      ['cantidad fraccionaria', { ...base, items: [{ furnitureId: furniture.id, qty: 1.5 }] }],
      ['mueble inexistente', { ...base, items: [{ furnitureId: 'no-existe', qty: 1 }] }],
      ['mueble retirado en documento nuevo', { ...base, items: [{ furnitureId: retired.id, qty: 1 }] }],
      ['acabado inexistente', { ...base, finish: 'NO-EXISTE', items: [{ furnitureId: furniture.id, qty: 1 }] }],
      ['factor 0', { ...base, factor: 0, items: [{ furnitureId: furniture.id, qty: 1 }] }],
      ['mano de obra negativa', { ...base, laborPerUnit: -500, items: [{ furnitureId: furniture.id, qty: 1 }] }],
      ['descuento mayor a 100 %', { ...base, distributorDiscount: 1.5, items: [{ furnitureId: furniture.id, qty: 1 }] }],
      ['cubierta que es tablero', { ...base, countertopMaterialId: board.id, items: [{ furnitureId: furniture.id, qty: 1 }] }],
      ['sin nombre de cliente', { ...base, clientName: '  ', items: [{ furnitureId: furniture.id, qty: 1 }] }],
    ];
    for (const [label, payload] of bad) {
      const res = await post(payload);
      check(res.status === 400, `cocina: ${label} se rechaza (400)`, (await body(res)).error);
    }

    /* ---------- Cocinas: redondeo a centavos ---------- */
    const okRes = await post({ ...base, countertopMaterialId: counter.id, items: [{ furnitureId: furniture.id, qty: 3 }] });
    const q = await body(okRes);
    check(okRes.status === 201, 'cocina válida se crea (201)');
    const money = ['furnitureSale', 'countertopSale', 'ivaAmount', 'totalWithIva', 'distributorTotal', 'furnitureCost'];
    check(money.every((k) => isCents(q[k])), 'cocina: todos los importes guardados están en centavos', money.map((k) => q[k]).join(' / '));
    const linesSum = round2(q.items.reduce((a: number, it: Json) => a + it.unitPrice * it.qty, 0));
    check(linesSum === q.furnitureSale, 'cocina: las partidas suman exactamente la venta de muebles', `${linesSum} = ${q.furnitureSale}`);
    check(round2(q.furnitureSale + q.countertopSale + q.ivaAmount) === q.totalWithIva, 'cocina: subtotal + IVA = total al centavo');

    /* ---------- Cocinas: edición conserva el retirado que ya traía ---------- */
    await db.quotationItem.create({
      data: { quotationId: q.id, furnitureId: retired.id, qty: 1, code: retired.code, name: retired.name },
    });
    const keepRes = await putQuotation(
      send('PUT', `/api/quotations/${q.id}`, cookie, { ...base, items: [{ furnitureId: furniture.id, qty: 1 }, { furnitureId: retired.id, qty: 1 }] }),
      P(q.id)
    );
    check(keepRes.status === 200, 'editar: un mueble retirado que el documento ya tenía se acepta', (await body(keepRes)).error);
    const negPut = await putQuotation(send('PUT', `/api/quotations/${q.id}`, cookie, { ...base, items: [{ furnitureId: furniture.id, qty: -1 }] }), P(q.id));
    check(negPut.status === 400, 'editar: cantidad negativa se rechaza (400)');
    const missingPut = await putQuotation(send('PUT', '/api/quotations/no-existe', cookie, { ...base, items: [{ furnitureId: furniture.id, qty: 1 }] }), P('no-existe'));
    check(missingPut.status === 404, 'editar: documento inexistente da 404');

    /* ---------- PDF comercial: sin factor ni costos ---------- */
    const pdfRes = await getPdf(send('GET', `/api/quotations/${q.id}/pdf?prices=1`, cookie), P(q.id));
    const text = pdfText(Buffer.from(await pdfRes.arrayBuffer()));
    check(pdfRes.status === 200, 'el PDF con precios se genera');
    check(text.includes('pesos mexicanos'), 'el texto del PDF se puede leer (control)');
    check(!/factor/i.test(text), 'el PDF no menciona el factor de venta');

    /* ---------- Maquila: entradas inválidas ---------- */
    const mq = { clientName: 'ZZ-E2E Carpintero', kind: 'MAQUILA', finish: 'BLANCO', applyDistributor: false, items: [] };
    const piece = (over: Json) => ({ ...mq, maquilaPieces: [{ name: 'Costado', qty: 2, length: 700, width: 500, materialId: board.id, ...over }] });
    const badMaq: [string, unknown][] = [
      ['pieza sin material', piece({ materialId: null })],
      ['pieza con material inexistente', piece({ materialId: 'no-existe' })],
      ['pieza con material de cubierta', piece({ materialId: counter.id })],
      ['pieza más grande que la hoja', piece({ length: 5000, width: 3000 })],
      ['pieza con veta que solo cabe girada', piece({ length: 1500, width: 2000, grain: true })],
      ['pieza con largo 0', piece({ length: 0 })],
      ['pieza con cantidad negativa', piece({ qty: -1 })],
      ['pasadas fraccionarias', { ...piece({}), cutQty: 12.5 }],
      ['tarifa de corte negativa', { ...piece({}), cutCostPerPass: -1 }],
      ['hojas de un tablero sin precio de hoja', { ...mq, maquilaLines: [{ materialId: noPrice.id, sheetsQty: 2, edgeBandMl: 0 }] }],
      ['hojas negativas', { ...mq, maquilaLines: [{ materialId: board.id, sheetsQty: -2, edgeBandMl: 0 }] }],
    ];
    for (const [label, payload] of badMaq) {
      const res = await post(payload);
      check(res.status === 400, `maquila: ${label} se rechaza (400)`, (await body(res)).error);
    }
    const sinVeta = await post(piece({ length: 1500, width: 2000, grain: false }));
    check(sinVeta.status === 201, 'maquila: pieza sin veta que cabe girada se acepta (201)');

    /* ---------- Maquila: redondeo ---------- */
    const mRes = await post({ ...piece({ bandL1: true, bandA1: true }), cutQty: 7, cutsAreReal: true, cutCostPerPass: 10.333, edgeBandServiceCostMl: 9.777 });
    const m = await body(mRes);
    check(mRes.status === 201, 'maquila válida se crea (201)');
    const mMoney = ['materialsTotal', 'servicesTotal', 'ivaAmount', 'totalWithIva'];
    check(mMoney.every((k) => isCents(m[k])), 'maquila: importes en centavos', mMoney.map((k) => m[k]).join(' / '));
    check(round2(m.materialsTotal + m.servicesTotal + m.ivaAmount) === m.totalWithIva, 'maquila: materiales + servicios + IVA = total al centavo');

    /* ---------- Motores puros ---------- */
    const fl: FurnitureLike = {
      id: 'f', code: 'F', name: 'F', category: 'x', width: 0, height: 0, depth: 0, appliesCountertop: false, countertopWidthM: 0,
      pieces: [{ name: 'p', qty: 1, length: 333, width: 333, grain: false, bandLong1: false, bandLong2: false, bandShort1: false, bandShort2: false, material: { id: 'm', name: 'm', type: 'TABLERO', costPerM2: 101.01, costPerMl: null, edgeBandCostMl: 0 } }],
      hardwareItems: [],
    };
    const t = computeQuoteTotals({ items: [{ furniture: fl, qty: 7 }], profile: null, factor: 6.7, laborPerUnit: 0, ivaRate: 0.16, distributorDiscount: 0.35, countertopFactor: 4, countertopMultipleM: 1.2 });
    check(t.furnitureSale === round2(t.perItem[0].unitPrice * 7), 'motor cocina: venta = precio unitario redondeado × cantidad');
    const mt = computeMaquilaTotals({ lines: [{ materialId: 'm', sheetsQty: 3, edgeBandMl: 12.345, material: { id: 'm', name: 'm', type: 'TABLERO', costPerM2: 0, costPerMl: null, edgeBandCostMl: 6.333, sheetCost: 1017.777 } }], cutQty: 9, cutCostPerPass: 10.333, edgeBandServiceCostMl: 9.777, ivaRate: 0.16 });
    check(isCents(mt.totalWithIva) && mt.totalWithIva === round2(mt.subtotal + mt.ivaAmount), 'motor maquila: total en centavos y consistente');
    check(round2(1.005) === 1.01 && round2(2.675) === 2.68, 'round2 redondea la mitad hacia arriba (1.005 → 1.01)');
  } finally {
    await db.quotation.deleteMany({ where: { clientName: { startsWith: 'ZZ-E2E' } } });
    await db.interaction.deleteMany({ where: { client: { name: { startsWith: 'ZZ-E2E' } } } });
    await db.furniture.deleteMany({ where: { id: { in: [furniture.id, retired.id] } } });
    await db.material.deleteMany({ where: { id: { in: [board.id, counter.id, noPrice.id] } } });
    await db.user.delete({ where: { id: user.id } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }

  console.log(failures ? `\n${failures} FALLO(S), ${passed} OK` : `\nE2E VALIDACIÓN COMPLETO — ${passed} verificaciones OK`);
  if (failures) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
