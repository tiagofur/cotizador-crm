/* ============================================================
 * Servidor del área de Optimización: arma el despiece de un
 * documento (cocina o maquila), genera planes de corte versionados
 * y aplica sus tableros/pasadas reales a precios y líneas.
 * ============================================================ */
import { createHash } from 'node:crypto';
import { db } from '@/lib/db';
import {
  cutPlanConfigFromSettings,
  optimizeCutPlan,
  type CutInputRow,
  type CutMaterialLike,
  type CutPlanConfig,
  type CutPlanResult,
} from '@/lib/optimizer';
import { computeMaquilaTotals, frozenMaterialCosts, withFrozenCosts, type MaquilaLineLike } from '@/lib/maquila-pricing';
import { getSettings, quotationInclude } from '@/lib/server/queries';
import { productionDespiece } from '@/lib/server/quotation-snapshot';
import { isEditable } from '@/lib/quotation-status';
import type { CutPlanConfigInput, CutPlanDTO, CutPlanStatusDTO, QuotationKind } from '@/lib/types';
import type { Prisma } from '@prisma/client';

type QuotationFull = Prisma.QuotationGetPayload<{ include: typeof quotationInclude }>;
type CutPlanRow = Prisma.CutPlanGetPayload<Record<string, never>>;

export class CutPlanError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function toCutMaterial(
  m: { id: string; name: string; sheetWidth?: number | null; sheetLength?: number | null; sheetCost?: number | null; isMaderado?: boolean } | null
): CutMaterialLike | null {
  if (!m) return null;
  return { id: m.id, name: m.name, sheetWidth: m.sheetWidth, sheetLength: m.sheetLength, sheetCost: m.sheetCost, isMaderado: m.isMaderado };
}

/** Despiece plano del documento en filas del optimizador (mm, veta, cantos) */
export async function buildCutInputRows(quotationId: string): Promise<{ quotation: QuotationFull; rows: CutInputRow[] }> {
  const q = await db.quotation.findUnique({ where: { id: quotationId }, include: quotationInclude });
  if (!q) throw new CutPlanError('Documento no encontrado', 404);
  const rows: CutInputRow[] = [];

  if (q.kind === 'MAQUILA') {
    for (const p of q.maquilaPieces) {
      rows.push({
        name: p.name,
        code: null,
        qty: p.qty,
        length: p.length,
        width: p.width,
        materialId: p.materialId,
        material: toCutMaterial(p.material),
        grain: p.grain,
        bandL1: p.bandL1,
        bandL2: p.bandL2,
        bandA1: p.bandA1,
        bandA2: p.bandA2,
      });
    }
  } else {
    // Lo que se vendió: la copia guardada de cada partida (o el catálogo en documentos viejos)
    const items = await db.quotationItem.findMany({ where: { quotationId }, orderBy: { id: 'asc' } });
    const { lines } = await productionDespiece(q, items);
    for (const { qty: mult, snapshot } of lines) {
      for (const p of snapshot.pieces) {
        const mat = p.material;
        // Las cubiertas se venden por ml; solo los tableros entran a la optimización
        if (!mat || (mat.type ?? 'TABLERO') !== 'TABLERO') continue;
        rows.push({
          name: `${snapshot.furniture.code} · ${p.name}`,
          code: p.code,
          qty: p.qty * mult,
          length: p.length,
          width: p.width,
          materialId: mat.id,
          material: toCutMaterial(mat),
          grain: p.grain,
          bandL1: p.bandLong1,
          bandL2: p.bandLong2,
          bandA1: p.bandShort1,
          bandA2: p.bandShort2,
        });
      }
    }
  }
  return { quotation: q, rows };
}

/** SHA-256 del despiece ordenado; cambia si se edita cualquier pieza o la hoja de su material */
export function fingerprintRows(rows: CutInputRow[]): string {
  const canonical = rows
    .map((r) =>
      [
        r.name,
        r.code ?? '',
        Math.round(r.qty),
        Math.round(r.length),
        Math.round(r.width),
        r.materialId ?? '',
        r.material ? `${Math.round(r.material.sheetLength ?? 0)}x${Math.round(r.material.sheetWidth ?? 0)}` : '',
        r.grain ? 1 : 0,
        r.bandL1 ? 1 : 0,
        r.bandL2 ? 1 : 0,
        r.bandA1 ? 1 : 0,
        r.bandA2 ? 1 : 0,
      ].join('|')
    )
    .sort();
  return createHash('sha256').update(canonical.join('\n')).digest('hex');
}

export function configFromInput(settings: { sawKerfMm: number; trimMarginMm: number; edgeBandThicknessMm: number; minRemnantWidthMm: number; minRemnantLengthMm: number }, overrides: CutPlanConfigInput = {}): CutPlanConfig {
  return cutPlanConfigFromSettings(settings, overrides);
}

export function toCutPlanDTO(row: CutPlanRow): CutPlanDTO {
  return {
    id: row.id,
    quotationId: row.quotationId,
    version: row.version,
    status: row.status as CutPlanDTO['status'],
    config: JSON.parse(row.configJson),
    result: JSON.parse(row.planJson),
    fingerprint: row.fingerprint,
    sheetsTotal: row.sheetsTotal,
    passesTotal: row.passesTotal,
    wastePercent: row.wastePercent,
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Genera un nuevo plan BORRADOR (versión consecutiva) para el documento */
export async function generateCutPlan(quotationId: string, overrides: CutPlanConfigInput = {}) {
  const { rows } = await buildCutInputRows(quotationId);
  if (!rows.length) {
    throw new CutPlanError('El documento no tiene despiece para optimizar', 400);
  }
  const settings = await getSettings();
  const config = configFromInput(settings, overrides);
  const result = optimizeCutPlan(rows, config);
  const fingerprint = fingerprintRows(rows);
  const last = await db.cutPlan.findFirst({ where: { quotationId }, orderBy: { version: 'desc' } });
  const plan = await db.cutPlan.create({
    data: {
      quotationId,
      version: (last?.version ?? 0) + 1,
      status: 'BORRADOR',
      configJson: JSON.stringify(config),
      planJson: JSON.stringify(result),
      fingerprint,
      sheetsTotal: result.totals.sheets,
      passesTotal: result.totals.passes,
      wastePercent: result.totals.wastePercent,
    },
  });
  return toCutPlanDTO(plan);
}

/** Genera y persiste un plan de corte como APLICADO (sin modificar líneas ni totales del documento).
 *  Pensado para guardar una maquila que ya fue optimizada y convertida a tableros completos en el cliente. */
export async function persistAppliedCutPlan(quotationId: string, overrides: CutPlanConfigInput = {}): Promise<CutPlanDTO | null> {
  const { rows } = await buildCutInputRows(quotationId);
  if (!rows.length) return null;
  const settings = await getSettings();
  const config = configFromInput(settings, overrides);
  const result = optimizeCutPlan(rows, config);
  if (result.totals.sheets <= 0) return null;
  const fingerprint = fingerprintRows(rows);
  const created = await db.$transaction(async (tx) => {
    const last = await tx.cutPlan.findFirst({ where: { quotationId }, orderBy: { version: 'desc' } });
    await tx.cutPlan.updateMany({
      where: { quotationId, status: 'APLICADO' },
      data: { status: 'BORRADOR', appliedAt: null },
    });
    return tx.cutPlan.create({
      data: {
        quotationId,
        version: (last?.version ?? 0) + 1,
        status: 'APLICADO',
        configJson: JSON.stringify(config),
        planJson: JSON.stringify(result),
        fingerprint,
        sheetsTotal: result.totals.sheets,
        passesTotal: result.totals.passes,
        wastePercent: result.totals.wastePercent,
        appliedAt: new Date(),
      },
    });
  });
  return toCutPlanDTO(created);
}

/** Estado del plan respecto al despiece vivo (obsolescencia) + herrajes para la lista de compras */
export async function getCutPlanStatus(quotationId: string): Promise<CutPlanStatusDTO> {
  const [plan, rows, hardware] = await Promise.all([
    db.cutPlan.findFirst({ where: { quotationId }, orderBy: { version: 'desc' } }),
    buildCutInputRows(quotationId).then(({ rows: r }) => r).catch(() => [] as CutInputRow[]),
    getMuebleHardware(quotationId),
  ]);
  const fingerprint = fingerprintRows(rows);
  return {
    plan: plan ? toCutPlanDTO(plan) : null,
    stale: !!plan && plan.fingerprint !== fingerprint,
    fingerprint,
    applied: !!plan && plan.status === 'APLICADO' && plan.fingerprint === fingerprint,
    hardware,
  };
}

export interface CutPlanHardwareItem {
  hardwareId: string;
  name: string;
  unit: string;
  qty: number;
}

/** Herrajes agregados de una cocina (partidas × herrajes del mueble) para la lista de compras */
export async function getMuebleHardware(quotationId: string): Promise<CutPlanHardwareItem[]> {
  const q = await db.quotation.findUnique({ where: { id: quotationId }, include: { items: { orderBy: { id: 'asc' } } } });
  if (!q || q.kind !== 'MUEBLE') return [];
  const { lines } = await productionDespiece(q, q.items);
  const agg = new Map<string, CutPlanHardwareItem>();
  for (const { qty: mult, snapshot } of lines) {
    for (const hi of snapshot.hardware) {
      if (mult <= 0 || hi.qty <= 0) continue;
      const prev = agg.get(hi.hardwareId);
      if (prev) prev.qty += hi.qty * mult;
      else agg.set(hi.hardwareId, { hardwareId: hi.hardwareId, name: hi.name, unit: hi.unit, qty: hi.qty * mult });
    }
  }
  return [...agg.values()].sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
}

function revisionDataFor(q: QuotationFull, note: string) {
  const esMaquila = q.kind === 'MAQUILA';
  return {
    quotationId: q.id,
    rev: q.rev,
    status: q.status,
    itemsJson: JSON.stringify(
      esMaquila
        ? q.maquilaLines.map((ln) => ({
            material: ln.material.name,
            sheetsQty: ln.sheetsQty,
            edgeBandMl: ln.edgeBandMl,
            unitSheetCost: ln.unitSheetCost,
            unitBandCostMl: ln.unitBandCostMl,
            notes: ln.notes,
          }))
        : q.items.map((it) => ({
            code: it.code,
            name: it.name,
            qty: it.qty,
            width: it.width,
            height: it.height,
            depth: it.depth,
            unitCost: it.unitCost,
            unitPrice: it.unitPrice,
          }))
    ),
    furnitureSale: q.furnitureSale,
    totalWithIva: q.totalWithIva,
    distributorTotal: q.orderCode ? q.distributorTotal : null,
    ...(esMaquila ? { materialsTotal: q.materialsTotal, servicesTotal: q.servicesTotal } : {}),
    note,
  };
}

export interface CutPlanApplyOutcome {
  plan: CutPlanDTO;
  quotation: QuotationFull;
  kind: QuotationKind;
  before: { sheets: number; passes: number; materialsTotal: number; servicesTotal: number; totalWithIva: number };
  after: { sheets: number; passes: number; materialsTotal: number; servicesTotal: number; totalWithIva: number };
}

/** Aplica el plan: hojas y pasadas reales al documento (maquila) o modo BOARDS (cocina) */
export async function applyCutPlan(quotationId: string, planId: string): Promise<CutPlanApplyOutcome> {
  const plan = await db.cutPlan.findUnique({ where: { id: planId } });
  if (!plan || plan.quotationId !== quotationId) throw new CutPlanError('Plan de corte no encontrado', 404);
  if (plan.status === 'APLICADO') throw new CutPlanError('Este plan ya está aplicado', 400);

  const q = await db.quotation.findUnique({ where: { id: quotationId }, include: quotationInclude });
  if (!q) throw new CutPlanError('Documento no encontrado', 404);
  // Aplicar el plan cambia hojas, pasadas y totales: solo mientras el documento se pueda editar
  if (!isEditable(q)) {
    const motivo =
      q.status === 'ENTREGADA' ? 'ya fue entregado' : q.status === 'CANCELADA' ? 'está cancelado' : 'ya no se puede modificar';
    throw new CutPlanError(`Este documento ${motivo}: el plan de corte no se puede aplicar`, 409);
  }

  // Guarda: el despiece no debe haber cambiado desde la generación del plan
  const { rows } = await buildCutInputRows(quotationId);
  if (fingerprintRows(rows) !== plan.fingerprint) {
    throw new CutPlanError('El despiece cambió después de generar el plan; re-optimiza antes de aplicar', 409);
  }

  const result = JSON.parse(plan.planJson) as CutPlanResult;
  const settings = await getSettings();
  const esMaquila = q.kind === 'MAQUILA';
  const esPedido = !!q.orderCode;
  // Aplicar el plan cambia hojas y pasadas, no precios: un material que el documento ya tenía
  // conserva su costo guardado; solo uno nuevo toma el del catálogo
  const frozen = frozenMaterialCosts(q.maquilaLines);
  const materials = await db.material.findMany({ where: { id: { in: result.stats.map((s) => s.materialId) } } });
  const matMap = new Map(materials.map((m) => [m.id, withFrozenCosts(m, frozen)]));
  const ops: Prisma.PrismaPromise<unknown>[] = [
    db.cutPlan.updateMany({ where: { quotationId, status: 'APLICADO' }, data: { status: 'BORRADOR', appliedAt: null } }),
    db.cutPlan.update({ where: { id: plan.id }, data: { status: 'APLICADO', appliedAt: new Date() } }),
  ];

  let before: CutPlanApplyOutcome['before'];
  let after: CutPlanApplyOutcome['after'];

  // El plan de una cocina es informativo (lista de compras); solo maquila cambia el documento
  if (!esMaquila) {
    throw new CutPlanError('El plan de muebles es informativo (qué comprar) y no se aplica al documento', 400);
  }

  {
    const cutRate = q.cutUnitCost || settings.cutCostPerPass;
    const bandRate = q.edgeBandUnitCost || settings.edgeBandServiceCostMl;
    const lines: (MaquilaLineLike & { unitSheetCost: number; unitBandCostMl: number; notes: string })[] = result.stats.map((s) => {
      const material = matMap.get(s.materialId) ?? null;
      return {
        materialId: s.materialId,
        sheetsQty: s.sheets,
        edgeBandMl: s.edgeBandMl,
        material,
        unitSheetCost: material?.sheetCost ?? 0,
        unitBandCostMl: material?.edgeBandCostMl ?? 0,
        notes: `Optimización v${plan.version}: ${s.piecesCount} piezas · ${s.passes} pasadas · ${s.yieldPercent.toFixed(1)}% aprovechamiento`,
      };
    });
    const totals = computeMaquilaTotals({
      lines,
      cutQty: plan.passesTotal,
      cutCostPerPass: cutRate,
      edgeBandServiceCostMl: bandRate,
      ivaRate: settings.ivaRate,
    });
    before = {
      sheets: q.maquilaLines.reduce((a, l) => a + l.sheetsQty, 0),
      passes: q.cutQty,
      materialsTotal: q.materialsTotal,
      servicesTotal: q.servicesTotal,
      totalWithIva: q.totalWithIva,
    };
    after = {
      sheets: plan.sheetsTotal,
      passes: plan.passesTotal,
      materialsTotal: totals.materialsTotal,
      servicesTotal: totals.servicesTotal,
      totalWithIva: totals.totalWithIva,
    };
    if (esPedido) ops.push(db.quotationRevision.create({ data: revisionDataFor(q, 'Aplicación del plan de corte optimizado') }));
    ops.push(
      db.quotation.update({
        where: { id: quotationId },
        data: {
          cutQty: plan.passesTotal,
          cutsEstimated: false,
          sheetsEstimated: false,
          cutUnitCost: cutRate,
          edgeBandUnitCost: bandRate,
          edgeBandMl: totals.edgeBandMlTotal,
          materialsTotal: totals.materialsTotal,
          servicesTotal: totals.servicesTotal,
          ivaAmount: totals.ivaAmount,
          totalWithIva: totals.totalWithIva,
          ...(esPedido ? { rev: q.rev + 1 } : {}),
          maquilaLines: {
            deleteMany: {},
            create: lines.map((ln, i) => ({
              materialId: ln.materialId,
              sheetsQty: ln.sheetsQty,
              edgeBandMl: ln.edgeBandMl,
              unitSheetCost: ln.unitSheetCost,
              unitBandCostMl: ln.unitBandCostMl,
              notes: ln.notes,
              order: i,
            })),
          },
        },
        include: quotationInclude,
      })
    );
  }

  await db.$transaction(ops);
  const [updatedPlan, quotation] = await Promise.all([
    db.cutPlan.findUniqueOrThrow({ where: { id: plan.id } }),
    db.quotation.findUniqueOrThrow({ where: { id: quotationId }, include: quotationInclude }),
  ]);
  return { plan: toCutPlanDTO(updatedPlan), quotation, kind: 'MAQUILA', before, after };
}
