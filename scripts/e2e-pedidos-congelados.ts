/* E2E: editar un documento no cambia en silencio lo cotizado, y producción usa la copia del
   despiece guardada al cotizar (no el catálogo de hoy). Datos temporales ZZ-E2E que se borran.
   Ejecutar SIEMPRE contra una copia con el esquema al día, con cwd = raíz del proyecto:
     DATABASE_URL=file:/tmp/copy.db bunx prisma db push --skip-generate
     DATABASE_URL=file:/tmp/copy.db bun scripts/e2e-pedidos-congelados.ts */
import { NextRequest } from 'next/server';
import * as XLSX from 'xlsx';
import { db } from '@/lib/db';
import { createSession, hashPassword } from '@/lib/server/auth';
import { round2 } from '@/lib/num';
import { buildCutInputRows, getMuebleHardware, generateCutPlan, applyCutPlan } from '@/lib/server/cut-plans';
import { POST as createQuotation } from '@/app/api/quotations/route';
import { PUT as putQuotation } from '@/app/api/quotations/[id]/route';
import { POST as orderRoute } from '@/app/api/quotations/[id]/order/route';
import { GET as excelRoute } from '@/app/api/quotations/[id]/excel/route';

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

async function main() {
  const stamp = String(Date.now()).slice(-7);
  const user = await db.user.create({
    data: { name: 'ZZ-E2E Tienda', email: `zz-e2e-cong-${stamp}@test.local`, passwordHash: await hashPassword('x'.repeat(12)), role: 'TIENDA' },
  });
  const cookie = `nahu_session=${await createSession({ id: user.id, role: 'TIENDA', passwordHash: user.passwordHash })}`;

  const board = await db.material.create({
    data: { name: `ZZ-E2E Tablero ${stamp}`, type: 'TABLERO', costPerM2: 300, sheetWidth: 1830, sheetLength: 2440, sheetCost: 1000, edgeBandCostMl: 6 },
  });
  const counter = await db.material.create({ data: { name: `ZZ-E2E Cubierta ${stamp}`, type: 'CUBIERTA', costPerMl: 800 } });
  const hinge = await db.hardware.create({ data: { name: `ZZ-E2E Bisagra ${stamp}`, unitCost: 40 } });
  const mk = (code: string, lateralLength: number) =>
    db.furniture.create({
      data: {
        code, name: `ZZ-E2E ${code}`, width: 600, height: 720, depth: 580, appliesCountertop: true, countertopWidthM: 0.6,
        pieces: { create: [
          { name: 'Lateral', qty: 2, length: lateralLength, width: 580, materialId: board.id, bandLong1: true, order: 0 },
          { name: 'Piso', qty: 1, length: 569, width: 580, materialId: board.id, order: 1 },
        ] },
        hardwareItems: { create: [{ hardwareId: hinge.id, qty: 2 }] },
      },
    });
  const F = await mk(`ZZ-E2E-F${stamp}`, 720);
  const G = await mk(`ZZ-E2E-G${stamp}`, 700);
  const base = { clientName: 'ZZ-E2E Cliente', finish: 'BLANCO', applyDistributor: false, countertopMaterialId: counter.id };
  const put = async (id: string, b: Json) => {
    const res = await putQuotation(send('PUT', `/api/quotations/${id}`, cookie, b), P(id));
    return { status: res.status, json: await body(res) };
  };

  try {
    /* ---------- 1. Cotizar guarda la copia del despiece ---------- */
    const created = await body(await createQuotation(send('POST', '/api/quotations', cookie, { ...base, items: [{ furnitureId: F.id, qty: 2 }] })));
    const items0 = await db.quotationItem.findMany({ where: { quotationId: created.id } });
    const snap0 = JSON.parse(items0[0].snapshotJson ?? 'null');
    check(!!snap0 && snap0.pieces.length === 2 && snap0.hardware[0]?.qty === 2, 'cotizar guarda la copia del despiece y herrajes de cada partida');
    check(created.items[0].snapshotJson === undefined, 'la copia no viaja en la respuesta de la API (se omite)');

    const ordered = await body(await orderRoute(send('POST', `/api/quotations/${created.id}/order`, cookie), P(created.id)));
    check(!!ordered.orderCode, `se convierte en pedido (${ordered.orderCode})`);
    const before = await db.quotation.findUniqueOrThrow({ where: { id: created.id }, include: { items: true } });

    /* ---------- 2. Cambia el catálogo después de vender ---------- */
    await db.material.update({ where: { id: board.id }, data: { sheetCost: 1300, edgeBandCostMl: 9 } });
    await db.material.update({ where: { id: counter.id }, data: { costPerMl: 960 } });
    await db.hardware.update({ where: { id: hinge.id }, data: { unitCost: 60, name: `ZZ-E2E Bisagra NUEVA ${stamp}` } });
    await db.piece.updateMany({ where: { furnitureId: F.id, name: 'Lateral' }, data: { length: 750 } });
    await db.furnitureHardware.updateMany({ where: { furnitureId: F.id }, data: { qty: 3 } });

    /* ---------- 3. Editar solo la nota no cambia precios ---------- */
    const notaOnly = await put(created.id, { ...base, notes: 'solo una nota', items: [{ furnitureId: F.id, qty: 2 }] });
    check(notaOnly.status === 200, 'editar el pedido (solo nota) responde 200', notaOnly.json.error);
    check(notaOnly.json.totalWithIva === before.totalWithIva, 'el total del pedido no cambia aunque subió el catálogo', `${before.totalWithIva} → ${notaOnly.json.totalWithIva}`);
    check(notaOnly.json.items[0].unitPrice === before.items[0].unitPrice, 'el precio unitario de la partida se conserva');
    check(notaOnly.json.countertopSale === before.countertopSale, 'la venta de cubierta se conserva');
    check(notaOnly.json.rev === before.rev + 1, 'la edición crea una revisión');

    /* ---------- 4. Producción usa la copia, no el catálogo ---------- */
    const { rows } = await buildCutInputRows(created.id);
    const lateral = rows.find((r) => r.name.endsWith('Lateral'));
    check(lateral?.length === 720 && lateral?.qty === 4, 'el plan de corte usa el lateral vendido (720 mm, 2 × 2)', `${lateral?.length} mm × ${lateral?.qty}`);
    const hw = await getMuebleHardware(created.id);
    check(hw.length === 1 && hw[0].qty === 4 && !hw[0].name.includes('NUEVA'), 'la lista de herrajes es la vendida (4 bisagras, nombre original)', `${hw[0]?.qty} ${hw[0]?.name}`);
    const xls = await excelRoute(send('GET', `/api/quotations/${created.id}/excel`, cookie), P(created.id));
    const wb = XLSX.read(Buffer.from(await xls.arrayBuffer()));
    const piezas = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets.PIEZAS, { header: 1 });
    const latRow = piezas.find((r) => r[3] === 'Lateral');
    check(latRow?.[6] === 720, 'el Excel de producción lista el lateral vendido (720 mm)', String(latRow?.[6]));
    const resumen = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets.RESUMEN, { header: 1 });
    check(resumen.some((r) => r[0] === 'Despiece' && String(r[1]).includes('Copia guardada')), 'el Excel indica que usa la copia guardada');

    /* ---------- 5. Agregar un mueble: el nuevo toma precio de hoy, el viejo conserva ---------- */
    const withG = await put(created.id, { ...base, items: [{ furnitureId: F.id, qty: 2 }, { furnitureId: G.id, qty: 1 }] });
    const itF = withG.json.items.find((i: Json) => i.furnitureId === F.id);
    check(itF.unitPrice === before.items[0].unitPrice, 'al agregar otro mueble, la partida existente conserva su precio');
    const fresh = await body(await createQuotation(send('POST', '/api/quotations', cookie, { ...base, items: [{ furnitureId: G.id, qty: 1 }] })));
    const itG = withG.json.items.find((i: Json) => i.furnitureId === G.id);
    check(itG.unitPrice === fresh.items[0].unitPrice, 'el mueble nuevo entra con el precio de hoy', `${itG.unitPrice} = ${fresh.items[0].unitPrice}`);

    /* ---------- 6. Recotizar explícitamente ---------- */
    const current = await put(created.id, { ...base, items: [{ furnitureId: F.id, qty: 2 }], pricing: 'current' });
    const freshF = await body(await createQuotation(send('POST', '/api/quotations', cookie, { ...base, items: [{ furnitureId: F.id, qty: 2 }] })));
    check(current.json.totalWithIva === freshF.totalWithIva && current.json.totalWithIva > before.totalWithIva, 'pricing=current recotiza con el catálogo de hoy', `${before.totalWithIva} → ${current.json.totalWithIva}`);
    const rowsAfter = (await buildCutInputRows(created.id)).rows.find((r) => r.name.endsWith('Lateral'));
    check(rowsAfter?.length === 750, 'al recotizar, la copia del despiece se actualiza (750 mm)');
    const bad = await put(created.id, { ...base, items: [{ furnitureId: F.id, qty: 2 }], pricing: 'otro' });
    check(bad.status === 400, 'un modo de precios inválido se rechaza (400)');

    /* ---------- 7. Documento viejo sin copia: se completa al volverse pedido ---------- */
    const old = await body(await createQuotation(send('POST', '/api/quotations', cookie, { ...base, items: [{ furnitureId: G.id, qty: 1 }] })));
    await db.quotationItem.updateMany({ where: { quotationId: old.id }, data: { snapshotJson: null } });
    const xlsOld = await excelRoute(send('GET', `/api/quotations/${old.id}/excel`, cookie), P(old.id));
    const resOld = XLSX.utils.sheet_to_json<(string | number)[]>(XLSX.read(Buffer.from(await xlsOld.arrayBuffer())).Sheets.RESUMEN, { header: 1 });
    check(resOld.some((r) => r[0] === 'Despiece' && String(r[1]).includes('catálogo actual')), 'sin copia, el Excel avisa que tomó el catálogo actual');
    await orderRoute(send('POST', `/api/quotations/${old.id}/order`, cookie), P(old.id));
    const oldItems = await db.quotationItem.findMany({ where: { quotationId: old.id } });
    check(oldItems.every((i) => !!i.snapshotJson), 'al convertir en pedido se guarda la copia que faltaba');

    /* ---------- 8. Maquila: costos de hoja y cintilla guardados ---------- */
    const mq = { clientName: 'ZZ-E2E Carpintero', kind: 'MAQUILA', finish: 'BLANCO', applyDistributor: false, items: [] };
    const pieces = [{ name: 'Costado', qty: 6, length: 700, width: 500, materialId: board.id, bandL1: true }];
    const m0 = await body(await createQuotation(send('POST', '/api/quotations', cookie, { ...mq, maquilaPieces: pieces, cutQty: 20, cutsAreReal: true })));
    const sheet0 = m0.maquilaLines[0].unitSheetCost;
    await db.material.update({ where: { id: board.id }, data: { sheetCost: 1700 } });
    const mKeep = await put(m0.id, { ...mq, maquilaPieces: pieces, cutQty: 20, cutsAreReal: true, notes: 'nota' });
    check(mKeep.json.maquilaLines[0].unitSheetCost === sheet0 && mKeep.json.totalWithIva === m0.totalWithIva, 'maquila: editar conserva el costo de hoja guardado y el total', `${m0.totalWithIva} → ${mKeep.json.totalWithIva}`);
    const plan = await generateCutPlan(m0.id, {});
    const applied = await applyCutPlan(m0.id, plan.id);
    const lineAfter = (applied.quotation as Json).maquilaLines[0];
    check(lineAfter.unitSheetCost === sheet0, 'maquila: aplicar el plan de corte cambia hojas/pasadas pero conserva el costo de hoja', `${lineAfter.unitSheetCost}`);
    const mCur = await put(m0.id, { ...mq, maquilaPieces: pieces, cutQty: 20, cutsAreReal: true, pricing: 'current' });
    check(mCur.json.maquilaLines[0].unitSheetCost === 1700, 'maquila: pricing=current toma el costo de hoja de hoy');
    check(round2(mCur.json.totalWithIva) === mCur.json.totalWithIva, 'maquila: total en centavos');
  } finally {
    await db.quotation.deleteMany({ where: { clientName: { startsWith: 'ZZ-E2E' } } });
    await db.interaction.deleteMany({ where: { client: { name: { startsWith: 'ZZ-E2E' } } } });
    await db.furniture.deleteMany({ where: { id: { in: [F.id, G.id] } } });
    await db.hardware.deleteMany({ where: { id: hinge.id } });
    await db.material.deleteMany({ where: { id: { in: [board.id, counter.id] } } });
    await db.user.delete({ where: { id: user.id } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }

  console.log(failures ? `\n${failures} FALLO(S), ${passed} OK` : `\nE2E PEDIDOS CONGELADOS COMPLETO — ${passed} verificaciones OK`);
  if (failures) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
