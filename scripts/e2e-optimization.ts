/* E2E del módulo de Optimización contra la DB real (datos temporales ZZ-E2E).
   Ejecutar con cwd = raíz del proyecto: bun scripts/e2e-optimization.ts */
import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { createSession } from '@/lib/server/auth';
import { generateCutPlan, applyCutPlan, getCutPlanStatus, type CutPlanApplyOutcome } from '@/lib/server/cut-plans';
import { GET as getCutPlanRoute } from '@/app/api/quotations/[id]/cut-plan/route';
import { POST as optimizeRoute } from '@/app/api/quotations/[id]/optimize/route';
import { GET as getPdfRoute } from '@/app/api/quotations/[id]/cut-plan/pdf/route';
import { GET as getPiecesCsvRoute } from '@/app/api/quotations/[id]/pieces-csv/route';
import { POST as createQuotationRoute } from '@/app/api/quotations/route';
import { PUT as updateQuotationRoute } from '@/app/api/quotations/[id]/route';
import { optimizeCutPlan, cutPlanConfigFromSettings } from '@/lib/optimizer';
import { buildMaquilaPiecesCsv } from '@/lib/maquila-csv';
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

  let autoPlanQuotationId: string | null = null;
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

    /* ---------- Auto-generación de CutPlan al pedir PDF de cocina sin plan previo ---------- */
    await db.cutPlan.deleteMany({ where: { quotationId: cocina.id } });
    const regenCocinaPdfRes = await getPdfRoute(
      new NextRequest(`http://localhost/api/quotations/${cocina.id}/cut-plan/pdf`, { headers: { cookie } }),
      { params: Promise.resolve({ id: cocina.id }) }
    );
    const regenCocinaBytes = new Uint8Array(await regenCocinaPdfRes.arrayBuffer());
    const regenCocinaStatus = await getCutPlanStatus(cocina.id);
    check(
      regenCocinaPdfRes.status === 200 &&
        regenCocinaBytes.length > 5000 &&
        String.fromCharCode(...regenCocinaBytes.slice(0, 5)) === '%PDF-' &&
        !!regenCocinaStatus.plan,
      'GET cut-plan/pdf auto-genera CutPlan en cocina sin plan previo',
      `bytes=${regenCocinaBytes.length} v${regenCocinaStatus.plan?.version}`
    );

    /* ---------- MAQUILA: optimizar y convertir a tableros desde POST/PUT ---------- */
    const settings = await db.settings.findUniqueOrThrow({ where: { id: 'default' } });
    const cutCfgInput = {
      sawKerfMm: settings.sawKerfMm,
      trimMarginMm: settings.trimMarginMm,
      edgeBandThicknessMm: settings.edgeBandThicknessMm,
      minRemnantWidthMm: settings.minRemnantWidthMm,
      minRemnantLengthMm: settings.minRemnantLengthMm,
      deductEdgeBand: true,
      allowRotationNoGrain: true,
    };
    const initialPieces = [
      { name: 'Costado', qty: 4, length: 700, width: 550, materialId: mat.id, grain: false, bandL1: true, bandL2: false, bandA1: false, bandA2: false },
      { name: 'Entrepaño', qty: 4, length: 600, width: 500, materialId: mat.id, grain: false, bandL1: true, bandL2: true, bandA1: false, bandA2: false },
    ];
    const initialOpt = optimizeCutPlan(
      initialPieces.map((p) => ({
        ...p,
        code: null,
        material: { id: mat.id, name: mat.name, sheetWidth: mat.sheetWidth, sheetLength: mat.sheetLength, sheetCost: mat.sheetCost, isMaderado: mat.isMaderado },
      })),
      cutPlanConfigFromSettings(settings, cutCfgInput)
    );
    const createAutoRes = await createQuotationRoute(
      new NextRequest('http://localhost/api/quotations', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          clientName: 'ZZ-E2E Carpintero AutoPlan',
          kind: 'MAQUILA',
          finish: 'BLANCO',
          applyDistributor: false,
          items: [],
          maquilaPieces: initialPieces,
          maquilaLines: initialOpt.stats.map((s) => ({ materialId: s.materialId, sheetsQty: s.sheets, edgeBandMl: Math.round(s.edgeBandMl * 100) / 100 })),
          cutQty: initialOpt.totals.passes,
          cutsAreReal: true,
          sheetsEstimated: false,
          cutPlanConfig: cutCfgInput,
        }),
      })
    );
    check(createAutoRes.status === 201, 'POST maquila optimizada responde 201');
    const createdAuto = (await createAutoRes.json()) as {
      id: string;
      sheetsEstimated: boolean;
      cutsEstimated: boolean;
      maquilaPieces: unknown[];
      maquilaLines: { materialId: string; sheetsQty: number }[];
    };
    autoPlanQuotationId = createdAuto.id;
    check(!createdAuto.sheetsEstimated && !createdAuto.cutsEstimated, 'POST maquila optimizada guarda hojas y cortes reales');
    check(createdAuto.maquilaPieces.length === initialPieces.length, 'POST maquila optimizada conserva el despiece');
    check(
      createdAuto.maquilaLines.length === initialOpt.stats.length &&
        createdAuto.maquilaLines.every((l) => initialOpt.stats.some((s) => s.materialId === l.materialId && s.sheets === l.sheetsQty)),
      'POST maquila optimizada guarda tableros completos exactos'
    );
    const autoStatus1 = await getCutPlanStatus(createdAuto.id);
    check(
      autoStatus1.applied && !autoStatus1.stale && autoStatus1.plan?.status === 'APLICADO' && autoStatus1.plan?.version === 1,
      'POST maquila optimizada persiste CutPlan v1 APLICADO y vigente',
      `v${autoStatus1.plan?.version} ${autoStatus1.plan?.status} stale=${autoStatus1.stale}`
    );
    const autoPdfRes = await getPdfRoute(
      new NextRequest(`http://localhost/api/quotations/${createdAuto.id}/cut-plan/pdf`, { headers: { cookie } }),
      { params: Promise.resolve({ id: createdAuto.id }) }
    );
    const autoPdfBytes = new Uint8Array(await autoPdfRes.arrayBuffer());
    check(
      autoPdfRes.status === 200 && autoPdfBytes.length > 5000 && String.fromCharCode(...autoPdfBytes.slice(0, 5)) === '%PDF-',
      'PDF de taller funciona inmediatamente tras guardar maquila optimizada',
      `${autoPdfBytes.length} bytes`
    );

    const updatedPieces = [
      ...initialPieces,
      { name: 'Puerta', qty: 2, length: 700, width: 400, materialId: mat.id, grain: false, bandL1: true, bandL2: true, bandA1: true, bandA2: true },
    ];
    const updatedOpt = optimizeCutPlan(
      updatedPieces.map((p) => ({
        ...p,
        code: null,
        material: { id: mat.id, name: mat.name, sheetWidth: mat.sheetWidth, sheetLength: mat.sheetLength, sheetCost: mat.sheetCost, isMaderado: mat.isMaderado },
      })),
      cutPlanConfigFromSettings(settings, cutCfgInput)
    );
    const updateAutoRes = await updateQuotationRoute(
      new NextRequest(`http://localhost/api/quotations/${createdAuto.id}`, {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          clientName: 'ZZ-E2E Carpintero AutoPlan',
          kind: 'MAQUILA',
          finish: 'BLANCO',
          applyDistributor: false,
          items: [],
          maquilaPieces: updatedPieces,
          maquilaLines: updatedOpt.stats.map((s) => ({ materialId: s.materialId, sheetsQty: s.sheets, edgeBandMl: Math.round(s.edgeBandMl * 100) / 100 })),
          cutQty: updatedOpt.totals.passes,
          cutsAreReal: true,
          sheetsEstimated: false,
          cutPlanConfig: cutCfgInput,
        }),
      }),
      { params: Promise.resolve({ id: createdAuto.id }) }
    );
    check(updateAutoRes.status === 200, 'PUT maquila re-optimizada responde 200');
    const autoStatus2 = await getCutPlanStatus(createdAuto.id);
    check(
      autoStatus2.applied && !autoStatus2.stale && autoStatus2.plan?.status === 'APLICADO' && autoStatus2.plan?.version === 2,
      'PUT maquila re-optimizada persiste CutPlan v2 APLICADO y vigente',
      `v${autoStatus2.plan?.version} ${autoStatus2.plan?.status} stale=${autoStatus2.stale}`
    );

    /* ---------- CSV de piezas de maquila y protección de fórmulas ---------- */
    const csvRes = await getPiecesCsvRoute(
      new NextRequest(`http://localhost/api/quotations/${createdAuto.id}/pieces-csv`, { headers: { cookie } }),
      { params: Promise.resolve({ id: createdAuto.id }) }
    );
    const csvText = await csvRes.text();
    check(
      csvRes.status === 200 &&
        (csvRes.headers.get('content-type') ?? '').includes('text/csv') &&
        csvText.startsWith('\uFEFF') &&
        csvText.includes('Pieza,Cantidad,Largo mm,Ancho mm,Material') &&
        csvText.includes('Costado') &&
        csvText.includes('Entrepaño'),
      'GET pieces-csv devuelve CSV UTF-8 con BOM y piezas',
      `status=${csvRes.status} bytes=${csvText.length}`
    );
    const sanitizedCsv = buildMaquilaPiecesCsv([
      { name: '=SUM(A1:A2)', qty: 1, length: 500, width: 300, notes: '+CMD' },
    ]);
    check(
      sanitizedCsv.includes("'=SUM(A1:A2)") && sanitizedCsv.includes("'+CMD"),
      'buildMaquilaPiecesCsv neutraliza prefijos de fórmula'
    );

    /* ---------- Auto-generación de CutPlan al pedir PDF sin plan previo ---------- */
    await db.cutPlan.deleteMany({ where: { quotationId: createdAuto.id } });
    const regenPdfRes = await getPdfRoute(
      new NextRequest(`http://localhost/api/quotations/${createdAuto.id}/cut-plan/pdf`, { headers: { cookie } }),
      { params: Promise.resolve({ id: createdAuto.id }) }
    );
    const regenPdfBytes = new Uint8Array(await regenPdfRes.arrayBuffer());
    const regenStatus = await getCutPlanStatus(createdAuto.id);
    check(
      regenPdfRes.status === 200 &&
        regenPdfBytes.length > 5000 &&
        String.fromCharCode(...regenPdfBytes.slice(0, 5)) === '%PDF-' &&
        !!regenStatus.plan,
      'GET cut-plan/pdf auto-genera CutPlan en maquila con piezas si no existía',
      `bytes=${regenPdfBytes.length} v${regenStatus.plan?.version}`
    );

    /* ---------- Overrides de parámetros de corte en PUT ---------- */
    const customCfg = { ...cutCfgInput, sawKerfMm: 5, trimMarginMm: 12, allowRotationNoGrain: false };
    const customOpt = optimizeCutPlan(
      updatedPieces.map((p) => ({
        ...p,
        code: null,
        material: { id: mat.id, name: mat.name, sheetWidth: mat.sheetWidth, sheetLength: mat.sheetLength, sheetCost: mat.sheetCost, isMaderado: mat.isMaderado },
      })),
      cutPlanConfigFromSettings(settings, customCfg)
    );
    const customPutRes = await updateQuotationRoute(
      new NextRequest(`http://localhost/api/quotations/${createdAuto.id}`, {
        method: 'PUT',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          clientName: 'ZZ-E2E Carpintero AutoPlan',
          kind: 'MAQUILA',
          finish: 'BLANCO',
          applyDistributor: false,
          items: [],
          maquilaPieces: updatedPieces,
          maquilaLines: customOpt.stats.map((s) => ({ materialId: s.materialId, sheetsQty: s.sheets, edgeBandMl: Math.round(s.edgeBandMl * 100) / 100 })),
          cutQty: customOpt.totals.passes,
          cutsAreReal: true,
          sheetsEstimated: false,
          cutPlanConfig: customCfg,
        }),
      }),
      { params: Promise.resolve({ id: createdAuto.id }) }
    );
    const customStatus = await getCutPlanStatus(createdAuto.id);
    check(
      customPutRes.status === 200 &&
        customStatus.plan?.config.sawKerfMm === 5 &&
        customStatus.plan?.config.trim.topMm === 12 &&
        customStatus.plan?.config.allowRotationNoGrain === false,
      'PUT maquila persiste overrides de parámetros de corte',
      `kerf=${customStatus.plan?.config.sawKerfMm} trim=${customStatus.plan?.config.trim.topMm} rot=${customStatus.plan?.config.allowRotationNoGrain}`
    );
  } finally {
    /* ---------- Limpieza ---------- */
    if (autoPlanQuotationId) {
      await db.quotation.deleteMany({ where: { id: autoPlanQuotationId } });
    }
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
