/* E2E del módulo de Optimización contra la DB real (datos temporales ZZ-E2E).
   Ejecutar con cwd = raíz del proyecto: bun scripts/e2e-optimization.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession } from '@/lib/server/auth';
import { generateCutPlan, applyCutPlan, getCutPlanStatus, type CutPlanApplyOutcome } from '@/lib/server/cut-plans';
import { GET as getCutPlanRoute } from '@/app/api/quotations/[id]/cut-plan/route';
import { POST as optimizeRoute } from '@/app/api/quotations/[id]/optimize/route';
import { GET as getPdfRoute } from '@/app/api/quotations/[id]/cut-plan/pdf/route';
import { writeFileSync } from 'node:fs';

let failures = 0;
function check(cond: boolean, msg: string, extra = '') {
  if (cond) console.log(`ok — ${msg}${extra ? ` (${extra})` : ''}`);
  else {
    failures++;
    console.error(`FALLO — ${msg}${extra ? ` (${extra})` : ''}`);
  }
}

async function main() {
  /* ---------- Datos de prueba ---------- */
  const mat = await db.material.create({
    data: {
      name: `ZZ-E2E MEL ${Date.now()}`,
      type: 'TABLERO',
      costPerM2: 320,
      sheetWidth: 1830,
      sheetLength: 2440,
      sheetCost: 1200,
      edgeBandCostMl: 5,
      thickness: '18mm',
    },
  });
  const hardware = await db.hardware.create({
    data: { name: `ZZ-E2E Bisagra ${Date.now()}`, unit: 'Pieza', unitCost: 40 },
  });
  const furniture = await db.furniture.create({
    data: {
      code: `ZZE2E${Date.now()}`,
      name: 'Gabinete E2E',
      category: 'Cocina',
      hardwareItems: { create: { hardwareId: hardware.id, qty: 4 } },
      pieces: {
        create: [
          { name: 'Fondo', qty: 2, length: 2144, width: 544, materialId: mat.id, grain: false, bandLong1: true, bandLong2: true, order: 0 },
          { name: 'Entrepaño', qty: 2, length: 528, width: 544, materialId: mat.id, grain: false, bandShort1: true, bandShort2: true, order: 1 },
          { name: 'Costado', qty: 2, length: 2000, width: 600, materialId: mat.id, grain: true, order: 2 },
        ],
      },
    },
  });
  const maquila = await db.quotation.create({
    data: {
      folio: `ZZ-E2E-MAQ-${Date.now()}`,
      kind: 'MAQUILA',
      clientName: 'ZZ-E2E Carpintero',
      finish: 'BLANCO',
      status: 'BORRADOR',
      maquilaPieces: {
        create: [
          { name: 'Fondo', qty: 4, length: 2144, width: 544, materialId: mat.id, grain: false, bandL1: true, bandL2: true, order: 0 },
          { name: 'Entrepaño', qty: 8, length: 528, width: 544, materialId: mat.id, grain: false, bandA1: true, bandA2: true, order: 1 },
          { name: 'Frente', qty: 6, length: 496, width: 296, materialId: mat.id, grain: false, bandL1: true, bandL2: true, bandA1: true, bandA2: true, order: 2 },
        ],
      },
    },
  });
  const cocina = await db.quotation.create({
    data: {
      folio: `ZZ-E2E-COT-${Date.now()}`,
      kind: 'MUEBLE',
      clientName: 'ZZ-E2E Cliente',
      finish: 'BLANCO',
      status: 'BORRADOR',
      items: { create: { furnitureId: furniture.id, qty: 1, code: furniture.code, name: furniture.name } },
    },
  });

  try {
    /* ---------- MAQUILA: generar → aplicar ---------- */
    const plan = await generateCutPlan(maquila.id, {});
    check(plan.result.totals.sheets > 0, 'maquila: plan con tableros', `${plan.result.totals.sheets} hojas, ${plan.result.totals.passes} pasadas, v${plan.version}`);
    check(plan.result.totals.pieces === 18, 'maquila: 18 piezas desenrolladas', String(plan.result.totals.pieces));

    const outcome: CutPlanApplyOutcome = await applyCutPlan(maquila.id, plan.id);
    const qAfter = await db.quotation.findUnique({ where: { id: maquila.id }, include: { maquilaLines: true } });
    check(!!qAfter && qAfter.cutQty === plan.passesTotal, 'maquila: cutQty = pasadas reales', String(qAfter?.cutQty));
    check(!!qAfter && !qAfter.cutsEstimated && !qAfter.sheetsEstimated, 'maquila: flags de estimado en false');
    check(
      !!qAfter && qAfter.maquilaLines.every((l) => plan.result.stats.some((s) => s.materialId === l.materialId && s.sheets === l.sheetsQty)),
      'maquila: líneas con hojas reales del plan',
      `${qAfter?.maquilaLines.length} línea(s)`
    );
    // Regresión: materialsTotal debe ser tableros + cintilla con costos vivos (hoja 1200, cintilla 5)
    const expectedMaterials = plan.result.stats.reduce((a, s) => a + s.sheets * 1200 + s.edgeBandMl * 5, 0);
    check(
      !!qAfter && Math.abs(qAfter.materialsTotal - expectedMaterials) < 0.01,
      'maquila: materialsTotal = tableros + cintilla',
      `${qAfter?.materialsTotal.toFixed(2)} vs ${expectedMaterials.toFixed(2)}`
    );
    check(
      !!qAfter && Math.abs(qAfter.totalWithIva - (qAfter.materialsTotal + qAfter.servicesTotal) * 1.16) < 0.01,
      'maquila: total con IVA consistente con subtotal',
      `${qAfter?.totalWithIva.toFixed(2)}`
    );
    check(Math.abs(outcome.after.totalWithIva - outcome.before.totalWithIva) > 0 || outcome.after.passes !== outcome.before.passes, 'maquila: el total cambió al aplicar');

    const status = await getCutPlanStatus(maquila.id);
    check(status.applied && !status.stale, 'maquila: estado aplicado y vigente');

    /* ---------- Obsolescencia ---------- */
    const piece = await db.maquilaPiece.findFirst({ where: { quotationId: maquila.id } });
    await db.maquilaPiece.update({ where: { id: piece!.id }, data: { width: 999 } });
    const staleStatus = await getCutPlanStatus(maquila.id);
    check(staleStatus.stale, 'maquila: editar pieza marca el plan obsoleto');
    let applyRejected = false;
    try {
      await applyCutPlan(maquila.id, plan.id);
    } catch {
      applyRejected = true;
    }
    check(applyRejected, 'maquila: no permite aplicar un plan obsoleto (409)');
    // Re-aplicar el plan viejo para probar rutas; regresar la pieza
    await db.maquilaPiece.update({ where: { id: piece!.id }, data: { width: 544 } });

    /* ---------- Rutas HTTP (con cookie de sesión) ---------- */
    const admin = await db.user.findFirst({ where: { role: 'ADMIN', active: true } });
    check(!!admin, 'existe usuario ADMIN para la sesión');
    const token = await createSession({ id: admin!.id, role: 'ADMIN', passwordHash: admin!.passwordHash });
    const cookie = `nahu_session=${token}`;

    const optimizeRes = await optimizeRoute(
      new NextRequest(`http://localhost/api/quotations/${maquila.id}/optimize`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ sawKerfMm: 4, trimMarginMm: 10 }),
      }),
      { params: Promise.resolve({ id: maquila.id }) }
    );
    check(optimizeRes.status === 200, 'ruta POST optimize responde 200');
    const plan2 = (await optimizeRes.json()) as { id: string; version: number };
    check(plan2.version === plan.version + 1, 'ruta optimize crea versión consecutiva', `v${plan2.version}`);

    const statusRes = await getCutPlanRoute(
      new NextRequest(`http://localhost/api/quotations/${maquila.id}/cut-plan`, { headers: { cookie } }),
      { params: Promise.resolve({ id: maquila.id }) }
    );
    check(statusRes.status === 200, 'ruta GET cut-plan responde 200');
    const statusDto = (await statusRes.json()) as { stale: boolean; plan: { version: number } };
    check(statusDto.plan.version === plan2.version && !statusDto.stale, 'ruta cut-plan devuelve plan vigente');

    const deniedRes = await getCutPlanRoute(
      new NextRequest(`http://localhost/api/quotations/${maquila.id}/cut-plan`),
      { params: Promise.resolve({ id: maquila.id }) }
    );
    check(deniedRes.status === 401, 'ruta cut-plan exige sesión (401 sin cookie)');

    const pdfRes = await getPdfRoute(
      new NextRequest(`http://localhost/api/quotations/${maquila.id}/cut-plan/pdf?version=${plan2.version}`, { headers: { cookie } }),
      { params: Promise.resolve({ id: maquila.id }) }
    );
    check(pdfRes.status === 200, 'ruta PDF responde 200');
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    check(pdfBytes.length > 5000 && String.fromCharCode(...pdfBytes.slice(0, 5)) === '%PDF-', 'PDF válido generado', `${pdfBytes.length} bytes`);
    writeFileSync('/tmp/e2e-plan-maquila.pdf', pdfBytes);

    /* ---------- COCINA: plan informativo (no cambia el documento) + lista de compras ---------- */
    const planCocina = await generateCutPlan(cocina.id, {});
    let muebleApplyRejected = false;
    try {
      await applyCutPlan(cocina.id, planCocina.id);
    } catch {
      muebleApplyRejected = true;
    }
    check(muebleApplyRejected, 'cocina: aplicar el plan se rechaza (informativo)');
    const cocinaAfter = await db.quotation.findUnique({ where: { id: cocina.id } });
    check(!!cocinaAfter && cocinaAfter.cutQty === 0 && !cocinaAfter.orderCode, 'cocina: el documento no fue tocado por el plan');

    const statusCocinaRes = await getCutPlanRoute(
      new NextRequest(`http://localhost/api/quotations/${cocina.id}/cut-plan`, { headers: { cookie } }),
      { params: Promise.resolve({ id: cocina.id }) }
    );
    check(statusCocinaRes.status === 200, 'ruta GET cut-plan de cocina responde 200');
    const statusCocina = (await statusCocinaRes.json()) as { hardware: { name: string; qty: number }[]; stale: boolean };
    check(
      statusCocina.hardware.length === 1 && Math.abs(statusCocina.hardware[0].qty - 4) < 1e-6,
      'cocina: herrajes agregados en el estado del plan (4 bisagras)',
      statusCocina.hardware.map((h) => `${h.name}×${h.qty}`).join(', ')
    );

    /* ---------- PDF de la cocina con página de lista de compras ---------- */
    const pdfCocinaRes = await getPdfRoute(
      new NextRequest(`http://localhost/api/quotations/${cocina.id}/cut-plan/pdf`, { headers: { cookie } }),
      { params: Promise.resolve({ id: cocina.id }) }
    );
    check(pdfCocinaRes.status === 200, 'PDF de cocina responde 200');
    const cd = new Uint8Array(await pdfCocinaRes.arrayBuffer());
    const disposition = pdfCocinaRes.headers.get('content-disposition') ?? '';
    check(disposition.includes('-optimizacion-v'), 'filename del PDF incluye versión', disposition);
    writeFileSync('/tmp/e2e-plan-cocina.pdf', cd);
  } finally {
    /* ---------- Limpieza ---------- */
    await db.quotation.deleteMany({ where: { folio: { startsWith: 'ZZ-E2E-' } } });
    await db.furniture.deleteMany({ where: { code: { startsWith: 'ZZE2E' } } });
    await db.hardware.deleteMany({ where: { name: { startsWith: 'ZZ-E2E Bisagra' } } });
    await db.material.deleteMany({ where: { name: { startsWith: 'ZZ-E2E MEL' } } });
    console.log('\nlimpieza: datos ZZ-E2E eliminados');
  }

  if (failures) {
    console.error(`\n${failures} verificaciones fallaron`);
    process.exit(1);
  }
  console.log('\nE2E COMPLETO — TODO OK');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
